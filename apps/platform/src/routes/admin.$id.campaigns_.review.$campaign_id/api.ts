import { href, redirect, replace } from "react-router";
import { object, picklist, pipe, safeParse, string, uuid } from "valibot";
import { account_of, admin_ctx, user_ctx } from "#/.server/auth";
import { redirectWithSuccess } from "#/.server/toast";
import { change_rows } from "#/components/supporter-campaign/page";
import {
  format_ended_date,
  goal_amount,
  website_link,
} from "#/routes/org.$org.$campaign/format";
import { type ISupporterPage, supporter_message } from "@/campaign/supporter";
import { resp } from "@/helpers/https";
import { db } from "$/pg/db";
import { npo_get } from "$/pg/queries/npo";
import { user_reaches_npo } from "$/pg/queries/npo-access";
import { reg_public_ein } from "$/pg/queries/registration";
import {
  type INpoSupporterCampaign,
  sc_approve,
  sc_decline,
  sc_get_for_npo,
  type TStaleRequest,
} from "$/pg/queries/supporter-campaign";
import { notify_approved, notify_declined } from "$/supporter-campaign-notices";
import type { Route } from "./+types/route";

export type TKind = "campaign" | "changes";
export type TIntent = "approve" | "decline";

/** what pressing Approve agrees to. the page shows it beside the button, and an
 * approval stores it as it was shown */
const approval_statement = (kind: TKind, npo_name: string) =>
  kind === "changes"
    ? "Donors see the live version until you approve. If you decline, it stays as it is."
    : `Approving puts this page live and confirms that you can act for ${npo_name}. You can end the campaign any time.`;

const list_href = (npo_id: number) =>
  `${href("/admin/:id/campaigns", { id: String(npo_id) })}?tab=supporters`;

const review_href = (npo_id: number, campaign_id: string, request_id: string) =>
  `${href("/admin/:id/campaigns/review/:campaign_id", {
    id: String(npo_id),
    campaign_id,
  })}?${new URLSearchParams({ request: request_id })}`;

const public_href = ({ npo, page }: INpoSupporterCampaign) =>
  href("/org/:org/:campaign", {
    org: npo.slug || String(npo.id),
    campaign: page.slug,
  });

/** what became of a request that no longer waits */
function stale_notice(stale: TStaleRequest, supporter_name: string): string {
  if (stale === "withdrawn") return `${supporter_name} withdrew this request.`;
  if (stale === "declined") return "This request was already declined.";
  return `${stale.already} already approved this.`;
}

/** a page as the preview draws it, and the facts beside it */
async function shown_page(row: INpoSupporterCampaign, origin: string) {
  const { npo, page } = row;
  const [host, reg] = await Promise.all([
    npo_get(npo.id),
    reg_public_ein(npo.id),
  ]);
  return {
    npo: {
      name: npo.name,
      logo: npo.logo,
      ein: reg?.ein ?? null,
      website: website_link(host?.url ?? null)?.label ?? null,
    },
    image: page.banner ?? npo.image,
    story: page.story,
    videos: page.videos,
    goal: page_goal(page),
    ends_at: page.ends_at,
    increments: page.increments,
    address: `${origin}${public_href(row)}`.replace(/^https?:\/\//, ""),
  };
}

/** whether the person is on the nonprofit's own team. our staff open any
 * nonprofit's admin without being on it, and an answer is the nonprofit's own:
 * approving confirms that the person can act for it */
const answers_for = (user_id: string, npo_id: number) =>
  user_reaches_npo(db, user_id, npo_id);

const page_goal = (page: ISupporterPage) =>
  goal_amount(page.target_smart ? "smart" : page.target_number?.toString(), 0);

export const loader = async ({ context, params, url }: Route.LoaderArgs) => {
  const npo_id = context.get(admin_ctx);
  const asked = url.searchParams.get("request") ?? undefined;
  const row = await sc_get_for_npo(npo_id, params.campaign_id, asked);
  if (!row) throw resp.status(404);

  const none = {
    name: null,
    supporter: null,
    sent_at: null,
    is_live: false,
    view_to: null,
    latest_to: null,
    page: null,
    changes: null,
    request: null,
    notice: null,
  };
  if (row.status === "hidden") {
    return { ...none, notice: stale_notice(row.stale, row.supporter.name) };
  }

  const { status, stale, request_id, npo, supporter } = row;
  const known = {
    ...none,
    name: row.page.name,
    supporter: { name: supporter.name, email: supporter.email },
    is_live: status === "live" || status === "changes_waiting",
    view_to: row.campaign && public_href(row),
  };
  if (stale) {
    const notice = stale_notice(stale, supporter.name);
    // a newer request opens only by asking for it, never in this one's place
    const latest_to = request_id && review_href(npo_id, row.id, request_id);
    return { ...known, notice, latest_to };
  }
  if (row.ended) {
    const on = format_ended_date(row.ended.at);
    return { ...known, notice: `This campaign ended on ${on}.` };
  }
  if (!request_id) throw redirect(list_href(npo_id));

  const kind: TKind = row.changes ? "changes" : "campaign";
  const can_answer = await answers_for(context.get(user_ctx).id, npo_id);
  return {
    ...known,
    sent_at: row.sent_at,
    page: row.changes ? null : await shown_page(row, url.origin),
    changes:
      row.changes &&
      change_rows(row.page, row.changes, {
        host_image: npo.image,
        whole_story: true,
      }),
    notice: can_answer ? null : `Only an admin of ${npo.name} can answer this.`,
    request: can_answer
      ? {
          id: request_id,
          kind,
          statement: approval_statement(kind, npo.name),
        }
      : null,
  };
};

const answer = object({
  intent: picklist(["approve", "decline"] satisfies TIntent[]),
  request_id: pipe(string(), uuid()),
  message: supporter_message,
});

/** an approval that can't go through until the supporter changes the page */
export interface IProblem {
  problem: string;
}

/** answers the request the form names, and no other: one that was withdrawn or
 * answered meanwhile leads back to its own page, which says so */
export const action = async (args: Route.ActionArgs) => {
  const npo_id = args.context.get(admin_ctx);
  const id = args.params.campaign_id;
  const form = safeParse(
    answer,
    Object.fromEntries(await args.request.formData())
  );
  if (!form.success) throw resp.status(400, form.issues[0].message);
  const { intent, request_id, message } = form.output;
  const user = args.context.get(user_ctx);
  if (!(await answers_for(user.id, npo_id))) throw resp.status(403);

  const read = () => sc_get_for_npo(npo_id, id, request_id);
  const row = await read();
  if (!row) throw resp.status(404);
  const back = () => replace(review_href(npo_id, id, request_id));
  if (row.status === "hidden" || row.request_id !== request_id) return back();

  if (intent === "decline") {
    const done = await sc_decline({ npo_id, id, request_id, message });
    if (typeof done !== "object" || "already" in done) return back();
    const { kind } = done;
    await notify_declined({ campaign_id: id, request_id, kind, message });
    const declined = kind === "changes" ? "Changes declined." : "Declined.";
    return redirectWithSuccess(
      list_href(npo_id),
      `${declined} We emailed ${row.supporter.name}.`
    );
  }

  const done = await sc_approve({
    npo_id,
    id,
    request_id,
    admin: { id: user.id, name: (await account_of(user)).name },
    statement: approval_statement(
      row.changes ? "changes" : "campaign",
      row.npo.name
    ),
  });
  if (typeof done === "object" && !("already" in done)) {
    const { kind, name } = done;
    await notify_approved({ campaign_id: id, request_id, kind });
    return redirectWithSuccess(
      list_href(npo_id),
      kind === "changes" ? "Changes are live" : `${name} is live`
    );
  }
  if (done === "slug_taken") {
    return {
      problem: `Another campaign already uses this campaign link. Decline this one and ask ${row.supporter.name} to change it.`,
    } satisfies IProblem;
  }
  const now = done === "refused" ? await read() : undefined;
  // still waiting, so what refused it is its own end date
  if (now && now.status !== "hidden" && now.request_id === request_id) {
    return {
      problem: `The end date has passed. Decline this and ask ${row.supporter.name} to change it.`,
    } satisfies IProblem;
  }
  return back();
};

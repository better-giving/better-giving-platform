import { href, replace } from "react-router";
import { picklist, safeParse } from "valibot";
import { user_ctx } from "#/.server/auth";
import { replaceWithSuccess } from "#/.server/toast";
import { change_rows } from "#/components/supporter-campaign/page";
import { edit_href } from "#/components/supporter-campaign/schema";
import { goal_amount, website_link } from "#/routes/org.$org.$campaign/format";
import type { ISupporterPage } from "@/campaign/supporter";
import { resp } from "@/helpers/https";
import { npo_get } from "$/pg/queries/npo";
import { reg_public_ein } from "$/pg/queries/registration";
import {
  type ISupporterCampaign,
  sc_dismiss_answer,
  sc_end_by_supporter,
  sc_get_for_supporter,
  sc_withdraw,
} from "$/pg/queries/supporter-campaign";
import type { Route } from "./+types/route";
import type { TIntent } from "./page";

/** the person's campaign and who they are */
async function own({ context, params }: Route.LoaderArgs) {
  const user = context.get(user_ctx);
  const row = await sc_get_for_supporter(user.id, params.id);
  if (!row) throw resp.status(404);
  return { user, row };
}

/** what the page says about the nonprofit in its preview */
async function legal_facts(npo_id: number) {
  const [npo, reg] = await Promise.all([
    npo_get(npo_id),
    reg_public_ein(npo_id),
  ]);
  return {
    ein: reg?.ein ?? null,
    website: website_link(npo?.url ?? null)?.label ?? null,
  };
}

const page_goal = (page: ISupporterPage) =>
  goal_amount(page.target_smart ? "smart" : page.target_number?.toString(), 0);

function public_url({ npo, page }: ISupporterCampaign, origin: string) {
  const path = href("/org/:org/:campaign", {
    org: npo.slug || String(npo.id),
    campaign: page.slug,
  });
  return `${origin}${path}`;
}

export const loader = async (args: Route.LoaderArgs) => {
  const { row } = await own(args);
  const { status, page, npo, campaign, ended, last_answer } = row;
  if (status === "draft") return replace(edit_href(row.id));

  const previewed = status === "waiting" || status === "declined";
  const raised = campaign?.raised ?? 0;
  return {
    status,
    name: page.name,
    supporter_name: row.supporter.name,
    npo: {
      name: npo.name,
      logo: npo.logo,
      ...(previewed ? await legal_facts(npo.id) : { ein: null, website: null }),
    },
    image: page.banner ?? npo.image,
    /** the preview's story and videos */
    story: previewed ? page.story : null,
    videos: previewed ? page.videos : [],
    goal: campaign ? goal_amount(campaign.target, raised) : page_goal(page),
    raised,
    donors: row.donors,
    ends_at: page.ends_at,
    edit_to: edit_href(row.id),
    public_url: public_url(row, args.url.origin),
    changes:
      row.changes && change_rows(page, row.changes, { host_image: npo.image }),
    answer: last_answer && {
      kind: last_answer.kind,
      message: last_answer.message,
    },
    ended,
    now: new Date().toISOString(),
  };
};

const intents = picklist(["withdraw", "end", "dismiss"] satisfies TIntent[]);

/** an action that came too late changes nothing: the page then loads what the
 * campaign has become */
export const action = async (args: Route.ActionArgs) => {
  const { user, row } = await own(args);
  const form = await args.request.formData();
  const intent = safeParse(intents, form.get("intent"));
  if (!intent.success) throw resp.status(400);

  if (intent.output === "withdraw") {
    const done = await sc_withdraw(user.id, row.id);
    if (done === "ok" && row.status === "waiting") {
      return replaceWithSuccess(
        edit_href(row.id),
        "Withdrawn. Your page is a draft again."
      );
    }
  } else if (intent.output === "end") {
    await sc_end_by_supporter(user.id, row.id);
  } else {
    await sc_dismiss_answer(user.id, row.id);
  }
  return null;
};

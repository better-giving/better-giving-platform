import { data, href, redirect, replace } from "react-router";
import { get_session, to_auth } from "#/.server/auth";
import { replaceWithSuccess } from "#/.server/toast";
import { story_links } from "#/components/supporter-campaign/page";
import { UPLOAD_FAILED } from "#/components/upload/types";
import { slug_taken_message } from "#/routes/admin.$id.campaigns/copy";
import type { ISupporterPage } from "@/campaign/supporter";
import { report_error, report_undefined } from "@/errors/report";
import { resp, search } from "@/helpers/https";
import { type Quota, reserve_shared } from "$/auth/rate-limit";
import { blob } from "$/env";
import { db } from "$/pg/db";
import { user_reaches_npo } from "$/pg/queries/npo-access";
import {
  sc_create,
  sc_get_for_supporter,
  sc_npo,
  sc_npo_choices,
  sc_send,
} from "$/pg/queries/supporter-campaign";
import { public_host } from "$/r2-store";
import { notify_requested } from "$/supporter-campaign-notices";
import type { Route } from "./+types/route";
import { evaluate_campaign } from "./evaluate";
import {
  change_npo_href,
  check_page,
  edit_href,
  type IRefusal,
  type TIntent,
  UNSAVED,
} from "./schema";

/** the campaign's own page */
export const campaign_href = (id: string) =>
  href("/dashboard/funds/:id", { id });

/** the person and the nonprofit in `?npo=`, or where to go instead: sign-in, or
 * the admin of a nonprofit the person administers */
async function who(request: Request, url: URL) {
  const { user } = await get_session(request);
  if (!user) return to_auth(url);
  const npo_id = Number(search(url).npo);
  if (!Number.isInteger(npo_id) || npo_id <= 0) return { user, npo: undefined };
  if (await user_reaches_npo(db, user.id, npo_id)) {
    return redirect(
      href("/admin/:id/campaigns/new", { id: String(npo_id) }),
      302
    );
  }
  return { user, npo: await sc_npo(npo_id) };
}

export const loader = async ({ request, url }: Route.LoaderArgs) => {
  const at = await who(request, url);
  if (at instanceof Response) return at;
  const { npo: npo_param, draft, query = "", page } = search(url);
  if (npo_param) {
    if (!at.npo?.open) return redirect(href("/campaigns/new"));
    return { view: "form" as const, npo: at.npo, origin: url.origin };
  }
  if (draft && draft !== UNSAVED) {
    const row = await sc_get_for_supporter(at.user.id, draft);
    if (row?.status !== "draft" && row?.status !== "declined") {
      return redirect(href("/campaigns/new"));
    }
  }
  const choices = await sc_npo_choices({
    user_id: at.user.id,
    query,
    page: Math.max(1, Math.trunc(Number(page)) || 1),
  });
  return {
    view: "choose" as const,
    ...choices,
    own: draft ? [] : choices.own,
    draft: draft ?? null,
  };
};

/** whether a photo is one our own upload stored: public uploads all sit under
 * `u/` and are never replaced, so what a nonprofit approved stays what donors
 * see */
function own_photo(address: string): boolean {
  const { host, pathname } = new URL(address);
  return (
    host === public_host(blob.public_base_url) && /^\/u\/[^/]+$/.test(pathname)
  );
}

/** the posted form. text in the field no person sees is a bot's, which gets no
 * hint of what gave it away */
export async function read_submission(request: Request) {
  const body = await request.json().catch(() => null);
  if (typeof body !== "object" || !body) throw resp.status(400);
  if (body.middle_name) {
    console.warn("Honeypot triggered on a supporter campaign");
    throw resp.status(400);
  }
  const intent = (["save", "send", "move"] as const).find(
    (x): x is TIntent => x === body.intent
  );
  const read = intent && check_page(body.page, intent === "send");
  if (!read) throw resp.status(400);
  if ("page" in read && read.page.banner && !own_photo(read.page.banner)) {
    return { intent, errors: { banner: UPLOAD_FAILED } };
  }
  return { intent, ...read };
}

const SENDS_A_DAY: Quota = { max: 10, window_s: 24 * 60 * 60 };

/** counts a send against the person's day; a refusal when none is left */
async function limit_refusal(user_id: string): Promise<IRefusal | undefined> {
  try {
    const left = await reserve_shared(`campaign-send:${user_id}`, SENDS_A_DAY);
    return left ? undefined : { errors: {}, limited: true };
  } catch (err) {
    // fail closed: an uncounted send mails every admin of a nonprofit
    report_error(err);
    return { errors: {}, failed: true };
  }
}

/** why a page can't be sent. the day's limit goes first, so a page the text
 * check refuses counts too: each check costs a model call */
export const send_refusal = async (user_id: string, page: ISupporterPage) =>
  (await limit_refusal(user_id)) ?? (await text_refusal(page));

/** the refusal of a page the text check stops. a check that fails stops
 * nothing: the nonprofit still reads the page */
async function text_refusal(
  page: ISupporterPage
): Promise<IRefusal | undefined> {
  const bad = await evaluate_campaign({
    name: page.name,
    // a shop can sit behind ordinary words, or in a video's place
    story: [
      page.story_text,
      ...story_links(page.story).map((x) => x.href),
      ...page.videos,
    ].join("\n"),
  }).catch(report_undefined);
  return bad && { errors: { [bad.field]: bad.message } };
}

/** asks the nonprofit to approve the page, then opens the campaign */
export async function send_page(
  supporter_id: string,
  id: string,
  page: ISupporterPage
): Promise<IRefusal | Response> {
  const sent = await sc_send(supporter_id, id, page);
  if (sent === "slug_taken") return { errors: { slug: slug_taken_message() } };
  if (sent === "npo_closed") return { errors: {}, closed: true };
  if (typeof sent === "object") {
    await notify_requested({ campaign_id: id, request_id: sent.request_id });
  }
  return replace(campaign_href(id));
}

export const action = async ({ request, url }: Route.ActionArgs) => {
  const at = await who(request, url);
  if (at instanceof Response) return at;
  if (!at.npo) return redirect(href("/campaigns/new"));

  const read = await read_submission(request);
  if ("errors" in read) {
    return data<IRefusal>({ errors: read.errors }, { status: 400 });
  }
  const { intent, page } = read;
  const refusal =
    intent === "send" ? await send_refusal(at.user.id, page) : undefined;
  const id = await sc_create({
    npo_id: at.npo.id,
    supporter_id: at.user.id,
    page,
  });
  if (intent === "move") return replace(change_npo_href(id));
  if (intent === "save")
    return replaceWithSuccess(edit_href(id), "Draft saved");
  // the draft exists by now, so a failure still has to say where it is: a retry
  // from this form would create another
  const sent = refusal ??
    (await send_page(at.user.id, id, page).catch(report_undefined)) ?? {
      errors: {},
      failed: true,
    };
  if (sent instanceof Response) return sent;
  return data<IRefusal>({ ...sent, draft_id: id });
};

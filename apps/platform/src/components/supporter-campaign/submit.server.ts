import { href, replace } from "react-router";
import { UPLOAD_FAILED } from "#/components/upload/types";
import { slug_taken_message } from "#/routes/admin.$id.campaigns/copy";
import type { ISupporterPage } from "@/campaign/supporter";
import { report_error, report_undefined } from "@/errors/report";
import { resp } from "@/helpers/https";
import { type Quota, reserve_shared } from "$/auth/rate-limit";
import { blob } from "$/env";
import { sc_send } from "$/pg/queries/supporter-campaign";
import { public_host } from "$/r2-store";
import { notify_requested } from "$/supporter-campaign-notices";
import { evaluate_campaign } from "./evaluate";
import { story_links } from "./page";
import { check_page, type IRefusal, type TIntent } from "./schema";

/** the campaign's own page */
export const campaign_href = (id: string) =>
  href("/dashboard/funds/:id", { id });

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
  const intent = (["save", "send"] as const).find(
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

import type { DbOrTx } from "../pg/queries/helpers";
import { HOSTED_SITE_PATHS } from "./actions";
import { forward_if_hosted } from "./forward";
import { require_live_key, reserve_keyed } from "./gate";
import { problem } from "./problem";

const names_hosted_action = (request: Request) => {
  const { pathname } = new URL(request.url);
  return (
    HOSTED_SITE_PATHS.some((p) => p.test(pathname)) ||
    (request.method === "POST" &&
      /^\/connector\/v1\/donations\/?$/i.test(pathname))
  );
};

/** A request for an action Platform does not serve. A hosted nonprofit's site
 * serves some that Platform does not (the content actions), so a request with
 * a live key goes to its site when it has one; anyone else, and a classic
 * nonprofit, is told the action does not exist, with a pointer where the
 * action is a hosted site's. */
export async function answer_unserved(
  db: DbOrTx,
  request: Request
): Promise<Response> {
  const unknown = problem(404, "unknown_action");
  const live = await require_live_key(db, request);
  if (live instanceof Response) {
    // a hosted site's actions are advertised by hello, so a refused key on one
    // is told to reconnect; anything else keeps the plain unknown answer
    // (a request with no key at all stays unknown)
    return request.headers.has("authorization") && names_hosted_action(request)
      ? live
      : unknown;
  }
  if (!reserve_keyed(live.id)) return problem(429, "rate_limited");
  const forwarded = await forward_if_hosted(db, request, live.npo_id);
  if (forwarded) return forwarded;
  const { pathname } = new URL(request.url);
  if (HOSTED_SITE_PATHS.some((p) => p.test(pathname))) {
    return problem(422, "invalid", {
      detail:
        "This action belongs to nonprofits with their own site. This nonprofit's campaign pages are edited with the block actions (get_block_catalog, update_campaign_blocks). No action edits its donation page.",
    });
  }
  return unknown;
}

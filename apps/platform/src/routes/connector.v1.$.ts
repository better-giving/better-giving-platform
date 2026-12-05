import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { HOSTED_SITE_PATHS } from "$/connector/actions";
import { forward_if_hosted } from "$/connector/forward";
import { require_live_key, reserve_keyed } from "$/connector/gate";
import { connector_route } from "$/connector/http";
import { problem } from "$/connector/problem";
import { db } from "$/pg/db";

// no action of Platform's lives here. A hosted nonprofit's site serves some
// that Platform does not (the content actions), so a request with a live key
// goes to its site when it has one; anyone else, and a classic nonprofit,
// is told the action does not exist, with a pointer where the action is a
// hosted site's.
const unserved = connector_route(async ({ request }: LoaderFunctionArgs) => {
  const unknown = problem(404, "unknown_action");
  const live = await require_live_key(db, request);
  if (live instanceof Response) return unknown;
  if (!reserve_keyed(live.id)) return problem(429, "rate_limited");
  const forwarded = await forward_if_hosted(db, request, live.npo_id);
  if (forwarded) return forwarded;
  const { pathname } = new URL(request.url);
  if (HOSTED_SITE_PATHS.some((p) => p.test(pathname))) {
    return problem(422, "invalid", {
      detail:
        "This action belongs to nonprofits with their own site. This nonprofit's pages are edited with the block actions (get_block_catalog, update_campaign_blocks, update_donation_page_blocks).",
    });
  }
  return unknown;
});

export const loader = unserved;

export const action = (args: ActionFunctionArgs) => unserved(args);

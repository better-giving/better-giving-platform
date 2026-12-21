import { resp } from "@/helpers/https";
import { open_key, partner_route } from "$/partner/gate";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { token_estimate } from "$/token-estimate";
import type { Route } from "./+types/api.partner.v1.tokens.$code.estimate";

/** the public route's price, for a hosted site, which reaches Platform only
 * through the Partner API. the same for every nonprofit, so the caller may
 * reuse it for the 30 seconds the public route's edge cache holds it fresh;
 * `private`, because the request carried a key and no shared cache should
 * keep it */
const ESTIMATE_CACHE = "private, max-age=30";

export const loader = partner_route(
  async ({ request, params, context }: Route.LoaderArgs) => {
    const live = await open_key(db, request, "read", context);
    if (live instanceof Response) return live;
    const estimate = await token_estimate(params.code);
    if (!estimate) {
      return problem("not_found", { detail: "No token has this code." });
    }
    return resp.json(estimate, 200, { "cache-control": ESTIMATE_CACHE });
  }
);

export const action = partner_route(async () => problem("not_found"));

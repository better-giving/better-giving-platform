import { resp } from "@/helpers/https";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { token_estimate } from "$/token-estimate";
import { type IPartnerArgs, open_key, partner_route } from "../partner/gate";

/** the public route's price, for a hosted site, which calls the partner api and
 * never the platform's own routes. the same for every nonprofit, so the caller
 * may reuse it for the 30 seconds the public route's edge cache holds it fresh;
 * `private`, because the request carried a key and no shared cache should
 * keep it */
const ESTIMATE_CACHE = "private, max-age=30";

export const loader = partner_route(
  async ({ request, params, context }: IPartnerArgs<"code">) => {
    const live = await open_key(db, request, "read", context);
    if (live instanceof Response) return live;
    const estimate = await token_estimate(params.code);
    if (estimate === "not_found") {
      return problem("not_found", { detail: "No token has this code." });
    }
    if (estimate === "coin_not_accepted") {
      return problem("coin_not_accepted", {
        detail: `${params.code} can't be paid right now. Choose another coin.`,
      });
    }
    return resp.json(estimate, 200, { "cache-control": ESTIMATE_CACHE });
  }
);

export const action = partner_route(async () => problem("not_found"));

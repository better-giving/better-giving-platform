import { resp } from "@/helpers/https";
import { reversal_get } from "$/partner/events";
import { open_key, partner_route } from "$/partner/gate";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.reversals_.$id";

/** `GET /reversals/{id}`: the reversal as its newest event holds it. another
 * nonprofit's reversal is `not_found` */
export const loader = partner_route(
  async ({ request, params, context }: Route.LoaderArgs) => {
    const live = await open_key(db, request, "read", context);
    if (live instanceof Response) return live;
    const body = await reversal_get(db, live.npo_id, params.id);
    if (!body) return problem("not_found");
    return resp.json(body, 200, { "cache-control": "no-store" });
  }
);

export const action = partner_route(async () => problem("not_found"));

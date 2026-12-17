import { resp } from "@/helpers/https";
import { open_key, partner_route } from "$/partner/gate";
import { problem } from "$/partner/problem";
import { send_test } from "$/partner/webhook-deliveries";
import { NO_STORE } from "$/partner/webhook-http";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.webhook-endpoints_.$id.[test]";

export const loader = partner_route(async () => problem("not_found"));

/** one signed `test.ping` to this endpoint only. the answer says what the
 * endpoint replied, or why nothing could be sent */
export const action = partner_route(
  async ({ request, params, context }: Route.ActionArgs) => {
    if (request.method !== "POST") return problem("not_found");
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;
    const r = await send_test(db, live.npo_id, params.id);
    if (!r) return problem("not_found");
    return resp.json(
      {
        delivered: r.delivered,
        status: r.status,
        at: r.at,
        excerpt: r.excerpt,
        reason: r.reason,
        endpoint: r.endpoint,
      },
      200,
      NO_STORE
    );
  }
);

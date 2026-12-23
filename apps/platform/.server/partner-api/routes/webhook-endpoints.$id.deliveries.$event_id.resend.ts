import { resp } from "@/helpers/https";
import { type IPartnerArgs, open_key, partner_route } from "../../partner/gate";
import { problem } from "../../partner/problem";
import { resend_delivery } from "../../partner/webhook-deliveries";
import { failure, NO_STORE } from "../../partner/webhook-http";
import { db } from "../../pg/db";

export const loader = partner_route(async () => problem("not_found"));

/** queues one new attempt of an event still inside the 90 days kept. a
 * delivered event is sent again when asked; the attempt goes out on the next
 * sweep, so the answer is 202 */
export const action = partner_route(
  async ({ request, params, context }: IPartnerArgs<"id" | "event_id">) => {
    if (request.method !== "POST") return problem("not_found");
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;
    const r = await resend_delivery(
      db,
      live.npo_id,
      params.id,
      params.event_id
    );
    if (!r.ok) return failure(r);
    return resp.json(r.delivery, 202, NO_STORE);
  }
);

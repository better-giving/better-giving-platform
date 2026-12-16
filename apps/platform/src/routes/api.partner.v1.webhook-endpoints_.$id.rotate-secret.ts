import { resp } from "@/helpers/https";
import { open_key, partner_route } from "$/partner/gate";
import { problem } from "$/partner/problem";
import { rotate_endpoint } from "$/partner/webhook-endpoints";
import { failure, NO_STORE } from "$/partner/webhook-http";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.webhook-endpoints_.$id.rotate-secret";

export const loader = partner_route(async () => problem("not_found"));

/** the new secret is in this answer and nowhere else; the old one signs
 * beside it for 24 hours */
export const action = partner_route(
  async ({ request, params, context }: Route.ActionArgs) => {
    if (request.method !== "POST") return problem("not_found");
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;
    const r = await rotate_endpoint(db, live.npo_id, params.id);
    if (!r.ok) return failure(r);
    return resp.json({ ...r.endpoint, secret: r.secret }, 200, NO_STORE);
  }
);

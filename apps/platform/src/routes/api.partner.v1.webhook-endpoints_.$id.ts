import { resp } from "@/helpers/https";
import { open_key, partner_route } from "$/partner/gate";
import { problem } from "$/partner/problem";
import {
  get_endpoint,
  pause_endpoint,
  remove_endpoint,
  resume_endpoint,
  update_endpoint,
} from "$/partner/webhook-endpoints";
import {
  failure,
  NO_STORE,
  PatchBody,
  read_body,
} from "$/partner/webhook-http";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.webhook-endpoints_.$id";

export const loader = partner_route(
  async ({ request, params, context }: Route.LoaderArgs) => {
    const live = await open_key(db, request, "read", context);
    if (live instanceof Response) return live;
    const endpoint = await get_endpoint(db, live.npo_id, params.id);
    return endpoint ? resp.json(endpoint, 200, NO_STORE) : problem("not_found");
  }
);

/** `PATCH` changes the url, the types, or pauses and resumes; `DELETE`
 * removes the endpoint and its deliveries. every one acts on the key's own
 * nonprofit, whatever the id */
export const action = partner_route(
  async ({ request, params, context }: Route.ActionArgs) => {
    if (request.method !== "PATCH" && request.method !== "DELETE") {
      return problem("not_found");
    }
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;

    if (request.method === "DELETE") {
      const gone = await remove_endpoint(db, live.npo_id, params.id);
      return gone
        ? new Response(null, { status: 204, headers: NO_STORE })
        : problem("not_found");
    }

    const read = await read_body(request, PatchBody);
    if (!read.ok) return read.res;
    const { url, types, paused } = read.body;
    // pause and resume stand alone, so a refusal never leaves a change behind
    if (paused !== undefined) {
      const r = paused
        ? await pause_endpoint(db, live.npo_id, params.id)
        : await resume_endpoint(db, live.npo_id, params.id);
      return r.ok ? resp.json(r.endpoint, 200, NO_STORE) : failure(r);
    }
    const u = await update_endpoint(db, live.npo_id, params.id, { url, types });
    return u.ok ? resp.json(u.endpoint, 200, NO_STORE) : failure(u);
  }
);

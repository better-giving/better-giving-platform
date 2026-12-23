import { resp } from "@/helpers/https";
import { type IPartnerArgs, open_key, partner_route } from "../../partner/gate";
import { problem } from "../../partner/problem";
import {
  create_endpoint,
  list_endpoints,
} from "../../partner/webhook-endpoints";
import {
  CreateBody,
  failure,
  NO_STORE,
  read_body,
} from "../../partner/webhook-http";
import { db } from "../../pg/db";

export const loader = partner_route(
  async ({ request, context }: IPartnerArgs) => {
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;
    const endpoints = await list_endpoints(db, live.npo_id);
    return resp.json({ endpoints }, 200, NO_STORE);
  }
);

/** the secret is in this answer and nowhere else */
export const action = partner_route(
  async ({ request, context }: IPartnerArgs) => {
    if (request.method !== "POST") return problem("not_found");
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;
    const read = await read_body(request, CreateBody);
    if (!read.ok) return read.res;
    const r = await create_endpoint(db, {
      npo_id: live.npo_id,
      url: read.body.url,
      types: read.body.types,
    });
    if (!r.ok) return failure(r);
    return resp.json({ ...r.endpoint, secret: r.secret }, 201, NO_STORE);
  }
);

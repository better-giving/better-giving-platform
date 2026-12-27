import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { type IPartnerArgs, open_key, partner_route } from "../partner/gate";
import { tell_pledge } from "../partner/pledge";

export const loader = partner_route(async () => problem("not_found"));

export const action = partner_route(
  async ({ request, params, context }: IPartnerArgs<"id">) => {
    if (request.method !== "POST") return problem("not_found");
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;
    return tell_pledge(db, live.npo_id, params.id);
  }
);

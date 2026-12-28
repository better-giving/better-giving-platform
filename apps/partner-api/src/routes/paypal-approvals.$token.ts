import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { type IPartnerArgs, open_key, partner_route } from "../partner/gate";
import { read_paypal_approval } from "../partner/payments";

export const loader = partner_route(
  async ({ request, params, context }: IPartnerArgs<"token">) => {
    const live = await open_key(db, request, "read", context);
    if (live instanceof Response) return live;
    return read_paypal_approval(db, live.npo_id, params.token);
  }
);

export const action = partner_route(async () => problem("not_found"));

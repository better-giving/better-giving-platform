import { no_store } from "../../partner/dashboard/page";
import { wise_currencies } from "../../partner/dashboard/wise-relay";
import { type IPartnerArgs, partner_route } from "../../partner/gate";
import { open_member } from "../../partner/member-gate";
import { problem } from "../../partner/problem";
import { db } from "../../pg/db";

/** the currencies a bank account can be added in, as wise lists them */
export const loader = partner_route(
  async ({ request, context }: IPartnerArgs) => {
    const m = await open_member(db, request, "read", context);
    if (m instanceof Response) return m;
    const r = await wise_currencies();
    if (!r.ok) return r.response;
    return no_store({ currencies: r.data });
  }
);

export const action = partner_route(async () => problem("not_found"));

import { no_store, page_query } from "$/partner/dashboard/page";
import { earning_row } from "$/partner/dashboard/rows";
import { partner_route } from "$/partner/gate";
import { open_member } from "$/partner/member-gate";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { referrer_donations } from "$/pg/queries/dist";
import { npo_get } from "$/pg/queries/npo";
import type { Route } from "./+types/api.partner.v1.dashboard_.referrals_.earnings";

/** the earnings page: gifts to the nonprofits it referred, a page at a time,
 * never naming the donor. empty until the nonprofit is issued a referral id */
export const loader = partner_route(
  async ({ request, context }: Route.LoaderArgs) => {
    const m = await open_member(db, request, "read", context);
    if (m instanceof Response) return m;
    const q = page_query(new URL(request.url), "date");
    if (q instanceof Response) return q;

    const rid = (await npo_get(m.npo_id))?.referral_id;
    if (!rid) return no_store({ earnings: [], next_cursor: null });
    const page = await referrer_donations(rid, q);
    return no_store({
      earnings: page.items.map(earning_row),
      next_cursor: page.next ?? null,
    });
  }
);

export const action = partner_route(async () => problem("not_found"));

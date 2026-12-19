import { no_store, page_query } from "$/partner/dashboard/page";
import { owed_row, referral_payout_row } from "$/partner/dashboard/rows";
import { partner_route } from "$/partner/gate";
import { open_member } from "$/partner/member-gate";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { npo_get } from "$/pg/queries/npo";
import { referrer_owed_history } from "$/pg/queries/owed-history";
import { referrer_payout_list } from "$/pg/queries/referrer";
import type { Route } from "./+types/api.partner.v1.dashboard_.referrals_.payouts";

/** the referral payouts page: commissions paid out, a page at a time; the
 * first page adds what was owed and how it was recovered. empty until the
 * nonprofit is issued a referral id */
export const loader = partner_route(
  async ({ request, context }: Route.LoaderArgs) => {
    const m = await open_member(db, request, "read", context);
    if (m instanceof Response) return m;
    const q = page_query(new URL(request.url), "date");
    if (q instanceof Response) return q;

    const rid = (await npo_get(m.npo_id))?.referral_id;
    if (!rid) {
      return no_store({
        payouts: [],
        next_cursor: null,
        ...(!q.next && { owed_history: [] }),
      });
    }
    const [page, owed] = await Promise.all([
      referrer_payout_list(rid, q),
      q.next ? undefined : referrer_owed_history({ referrer_npo: rid }),
    ]);
    return no_store({
      payouts: page.items.map(referral_payout_row),
      next_cursor: page.next ?? null,
      ...(owed && { owed_history: owed.map(owed_row) }),
    });
  }
);

export const action = partner_route(async () => problem("not_found"));

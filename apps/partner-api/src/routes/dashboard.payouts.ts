import { held_row, payout_row, sent_row } from "$/partner/dashboard/rows";
import { problem } from "$/partner/problem";
import { payouts_page } from "$/payouts/payouts-page";
import { db } from "$/pg/db";
import { no_store, page_query } from "../partner/dashboard/page";
import { type IPartnerArgs, partner_route } from "../partner/gate";
import { open_member } from "../partner/member-gate";

/** the payouts page: bank payouts a page at a time, past any the held card
 * lists; the first page adds the held card and the stripe transfers */
export const loader = partner_route(
  async ({ request, context }: IPartnerArgs) => {
    const m = await open_member(db, request, "read", context);
    if (m instanceof Response) return m;
    const q = page_query(new URL(request.url), "date_id");
    if (q instanceof Response) return q;

    const p = await payouts_page(m.npo_id, q);
    return no_store({
      payouts: p.page.items.map(payout_row),
      next_cursor: p.page.next ?? null,
      has_bank: p.has_bank,
      bank_pending: p.bank_pending,
      bank_in_review: p.bank_in_review,
      by_hand: p.by_hand,
      ...(!q.next && {
        held: p.held && held_row(p.held.money, p.held.rails),
        stripe_sent: p.sent && sent_row(p.sent),
      }),
    });
  }
);

export const action = partner_route(async () => problem("not_found"));

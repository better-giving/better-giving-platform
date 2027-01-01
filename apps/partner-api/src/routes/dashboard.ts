import { payout_to } from "@/payouts/payout-to";
import { pooled_allocation } from "@/settlement/plan";
import { usd_minor } from "$/connector/money";
import {
  allocation_row,
  grant_row,
  hold_row,
  payout_row,
  payout_to_row,
  returned_row,
} from "$/partner/dashboard/rows";
import { problem } from "$/partner/problem";
import { next_payout_at, npo_balances } from "$/payouts/balances";
import { hold_flags } from "$/payouts/hold-flags";
import { npo_return_hold } from "$/payouts/resend-returned";
import { db } from "$/pg/db";
import { npo_bapp_in_review, npo_default_bapp } from "$/pg/queries/banking";
import {
  npo_bounced_payouts,
  npo_payouts,
  npo_returned_payouts,
  npo_settlements,
} from "$/pg/queries/payout";
import { no_store } from "../partner/dashboard/page";
import { type IPartnerArgs, partner_route } from "../partner/gate";
import { open_member } from "../partner/member-gate";

/** the dashboard as a person signed in through the site sees it: balances,
 * when the next payout runs and its minimum, the hold notices, the gift
 * split and the three latest of each list */
export const loader = partner_route(
  async ({ request, context }: IPartnerArgs) => {
    const m = await open_member(db, request, "read", context);
    if (m instanceof Response) return m;
    const id = m.npo_id;

    const [b, payouts, grants, pm, in_review, returned, bounced, hold] =
      await Promise.all([
        npo_balances(id),
        npo_payouts(id, { limit: 3 }),
        npo_settlements(id, { limit: 3 }),
        npo_default_bapp(id),
        npo_bapp_in_review(id),
        npo_returned_payouts(id),
        npo_bounced_payouts(id),
        npo_return_hold(id),
      ]);

    const by_hand = b.npo?.payout_method === "manual_wire";
    const notice = hold_row(hold_flags(hold));
    // a manual wire's next payout goes out by hand, so a returned or bounced
    // transfer does not hold it; a repair or chargeback still shows
    const future_hold =
      notice?.kind === "returned" || notice?.kind === "bounced";
    return no_store({
      as_of: new Date().toISOString(),
      currency: "USD",
      balances: {
        grants_minor: usd_minor(b.bal_cash),
        savings_minor: usd_minor(b.bal_liq),
        investments_minor: usd_minor(b.bal_lock),
      },
      next_payout_date: next_payout_at().toISOString(),
      payout_minimum_minor: usd_minor(b.payout_min),
      payout_to: payout_to_row(payout_to(pm, b.npo)),
      bank_pending: !pm && in_review,
      bank_in_review: in_review,
      by_hand,
      returned: returned_row(returned),
      bounced: returned_row(bounced),
      hold: by_hand && future_hold ? null : notice,
      recent_payouts: payouts.items.map(payout_row),
      recent_grants: grants.items.map(grant_row),
      // the split settlement applies: unset reads as the default, as the
      // page shows it
      allocation: allocation_row(pooled_allocation(b.npo?.allocation).alloc),
    });
  }
);

export const action = partner_route(async () => problem("not_found"));

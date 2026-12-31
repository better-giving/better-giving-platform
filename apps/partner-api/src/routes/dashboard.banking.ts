import { stripe_standing } from "@/payouts/payout-to";
import { is_linked } from "@/stripe-connect/readiness";
import {
  application_row,
  held_row,
  method_row,
} from "$/partner/dashboard/rows";
import { problem } from "$/partner/problem";
import { held_money_net } from "$/payouts/held-net";
import { db } from "$/pg/db";
import {
  npo_bapp_in_review,
  npo_bapps,
  npo_default_bapp,
} from "$/pg/queries/banking";
import { npo_get } from "$/pg/queries/npo";
import { connect_card_status } from "$/stripe-connect/card-status";
import { no_store } from "../partner/dashboard/page";
import { type IPartnerArgs, partner_route } from "../partner/gate";
import { open_member } from "../partner/member-gate";
import { npo_open_bank_requests } from "../pg/queries/bank-change-requests";

/** the banking page: the bank accounts filed (the page's first ten), the
 * stripe card, and what waits for a bank */
export const loader = partner_route(
  async ({ request, context }: IPartnerArgs) => {
    const m = await open_member(db, request, "read", context);
    if (m instanceof Response) return m;
    const id = m.npo_id;

    const [page, npo, bank, in_review, pending] = await Promise.all([
      npo_bapps(id),
      npo_get(id),
      npo_default_bapp(id),
      npo_bapp_in_review(id),
      npo_open_bank_requests(id),
    ]);
    const stripe = await connect_card_status(npo);
    const by_hand = npo?.payout_method === "manual_wire";
    const held_for = !bank && !by_hand && stripe_standing(npo);
    const held = held_for ? await held_money_net(db, id) : null;
    return no_store({
      methods: page.items.map(method_row),
      has_bank: !!bank,
      bank_pending: !bank && in_review,
      bank_in_review: in_review,
      by_hand,
      stripe,
      held:
        held && held_row(held, is_linked(stripe.status) ? "stripe" : "none"),
      // asked for over the api and not yet confirmed: not a payout method yet
      pending_applications: pending.map((r) =>
        application_row(r, m.member.email)
      ),
    });
  }
);

export const action = partner_route(async () => problem("not_found"));

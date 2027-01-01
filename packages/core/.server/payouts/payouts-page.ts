import type { IHeldMoney, IPayout } from "@/payouts";
import { stripe_standing } from "@/payouts/payout-to";
import type { INpoSent } from "@/stripe-connect/sent";
import { db } from "../pg/db";
import { npo_bapp_in_review, npo_default_bapp } from "../pg/queries/banking";
import { has_held_money } from "../pg/queries/held-money";
import type { IPage } from "../pg/queries/helpers";
import { npo_get } from "../pg/queries/npo";
import { npo_payouts } from "../pg/queries/payout";
import { npo_sent_transfers } from "../stripe-connect/sent";
import { held_money_net } from "./held-net";

/** which way the held card points a nonprofit with no bank: to its linked
 * stripe account, or to linking one */
export type HeldRails = "stripe" | "none";

export interface IPayoutsStanding {
  /** a default bank is on file */
  has_bank: boolean;
  /** no default bank, and one filed waits for review */
  bank_pending: boolean;
  /** one filed waits for review, with or without a default bank */
  bank_in_review: boolean;
  /** staff send its payouts by hand, on no schedule */
  by_hand: boolean;
  /** the held card speaks of stripe, so it is for a nonprofit with no bank
   * that linked stripe instead (`stripe_standing`). null for any other, and
   * for one paid by hand: a wire needs no default bank */
  held_rails: HeldRails | null;
}

export async function payouts_standing(
  npo_id: number
): Promise<IPayoutsStanding> {
  const [npo, bank, in_review] = await Promise.all([
    npo_get(npo_id),
    npo_default_bapp(npo_id),
    npo_bapp_in_review(npo_id),
  ]);
  const stripe = stripe_standing(npo);
  const by_hand = npo?.payout_method === "manual_wire";
  return {
    has_bank: !!bank,
    bank_pending: !bank && in_review,
    bank_in_review: in_review,
    by_hand,
    held_rails:
      bank || by_hand || !stripe
        ? null
        : stripe === "linked"
          ? "stripe"
          : "none",
  };
}

export interface IPayoutsHeld {
  money: IHeldMoney;
  rails: HeldRails;
}

export async function payouts_held(
  npo_id: number,
  { held_rails }: IPayoutsStanding
): Promise<IPayoutsHeld | null> {
  if (!held_rails) return null;
  return { money: await held_money_net(db, npo_id), rails: held_rails };
}

export const holds_money = (held: IPayoutsHeld | null) =>
  !!held && held.money.total > 0;

export interface IPayoutsPage extends IPayoutsStanding {
  page: IPage<IPayout>;
  /** first page only */
  sent: INpoSent | null;
  /** first page only */
  held: IPayoutsHeld | null;
}

/** the payouts page's data: a page of bank payouts, and on the first page the
 * stripe transfers and the held card */
export async function payouts_page(
  npo_id: number,
  { next, limit }: { next?: string; limit: number }
): Promise<IPayoutsPage> {
  const [standing, sent] = await Promise.all([
    payouts_standing(npo_id),
    next ? null : npo_sent_transfers(npo_id),
  ]);
  const held = next ? null : await payouts_held(npo_id, standing);
  // a load-more needs only whether anything is held, not what
  const holds = next
    ? !!standing.held_rails && (await has_held_money(db, npo_id))
    : holds_money(held);
  // pending payouts the held card lists have no bank to go to, so the bank
  // table pages past them: on every page, or a first page of them hides the
  // paid history behind it
  const page = await npo_payouts(npo_id, {
    next,
    limit,
    not_status: holds ? "pending" : undefined,
  });
  return { ...standing, page, sent, held };
}

import { eq } from "drizzle-orm";
import {
  calc_donation_settle,
  type IDonation,
  type IDonationUpdate,
  settle_msgs,
} from "@/donations";
import { amnt_sum } from "@/donations/helpers";
import type { NP } from "@/nowpayments/types";
import { usdpu_of } from "@/nowpayments/usdpu";
import { nowpayments } from "$/env";
import { np } from "$/kit/nowpayments";
import { enqueue } from "$/kit/queue";
import { push_events } from "$/partner/events";
import { type IArrivalArgs, settle_arrival } from "$/partner/payment-events";
import { coin_str } from "$/partner/payment-read";
import { db } from "$/pg/db";
import { donation_has_dists } from "$/pg/queries/dist";
import {
  donation_by_sttl_id,
  donation_settle_state_locked,
  donation_update,
  type SettleState,
  settle_state_of,
} from "$/pg/queries/donation";
import type { DbOrTx } from "$/pg/queries/helpers";
import { donations } from "$/pg/schema/donation";
import { alert, alert_all } from "../alert";
import { paid_amount, ref_of, to_settlement } from "../payment";
import { settle_rates } from "../rates";
import { transition } from "../status";

export type SettleOutcome =
  | { op: "settled"; id: string; late: boolean }
  /** this payment already settled the row; its messages were queued again */
  | { op: "duplicate"; id: string }
  /** the row is closed under another outcome; nothing written */
  | { op: "refused"; id: string }
  /** nothing written, nothing to raise */
  | { op: "ignored"; id: string; why: string };

const ORDER = { repeat: false };

/** run after the row lock is taken, so a hold that committed first is seen */
const is_held = async (tx: DbOrTx, id: string): Promise<boolean> => {
  const [row] = await tx
    .select({ held_at: donations.held_at })
    .from(donations)
    .where(eq(donations.id, id));
  return row?.held_at != null;
};

type Blocked = Exclude<SettleOutcome, { op: "settled" }>;

/** the outcome a row in `state` forces on this payment, or the settle it allows */
const settle_blocked = (
  id: string,
  state: SettleState,
  payment: NP.PaymentPayload
): Blocked | { op: "settle"; late: boolean } => {
  const action = transition(state, payment, ORDER);
  switch (action.op) {
    case "settle":
      return action;
    case "duplicate":
      return { op: "duplicate", id };
    case "refuse":
      return { op: "refused", id };
    case "ignore":
      return { op: "ignored", id, why: action.why };
    default:
      throw new Error(`unexpected ${action.op} on a nowpayments settle`);
  }
};

/**
 * the enqueue sits after the commit, so a delivery can leave a settled row
 * whose messages never went out, or only some of them; the delivery that finds
 * the row settled re-sends the receipt and match — absorbed by the receipt's
 * send claim and the match event's unique donation_id. the dist goes only
 * while the donation has no dist row: a fund's split is recomputed on each
 * run, so a member activated in between would get a share the first run
 * didn't count, and unique(donation_id, to_id) doesn't catch a new to_id.
 *
 * `row` was read `settled`: `transition` answers `duplicate` on no other
 * status. a refund can still commit between that read and the enqueue, so the
 * consumers re-check the row — `settle_npo` and `claim_receipt_send` skip a
 * reversed donation.
 */
const requeue = async (row: IDonation | undefined) => {
  if (!row?.settlement)
    throw new Error("duplicate settle without a settlement");
  const distributed = await donation_has_dists(row.id);
  const msgs = settle_msgs(
    { ...row, settlement: row.settlement },
    { match: true }
  ).filter((m) => !(distributed && m.id === "don-sttl-dist"));
  await enqueue(...msgs);
};

/**
 * the pay coin's live rate, else the intent's: a coin toggled off after the
 * donor paid answers 4xx on every redelivery, and holding the settle for a
 * rate would leave arrived funds unsettled once redelivery gives up
 */
export const settle_upusd = async (
  payment: NP.PaymentPayload,
  prior: IDonation
): Promise<{ upusd: number; valued_by: IArrivalArgs["valued_by"] }> => {
  try {
    const upusd = 1 / (await usdpu_of(np, payment.pay_currency));
    return { upusd, valued_by: "arrival_rate" };
  } catch (err) {
    await alert({
      title: "Settled at the intent's rate",
      type: "ERROR",
      body: `${ref_of(payment)} upusd:${prior.upusd} estimate: ${err instanceof Error ? err.message : String(err)}`,
    });
    return { upusd: prior.upusd, valued_by: "processor_estimate" };
  }
};

export const handle_settled = async (
  payment: NP.PaymentPayload,
  prior: IDonation
): Promise<SettleOutcome> => {
  // spares a redelivery the rate lookups; rechecked under the row lock below
  const early = settle_blocked(prior.id, settle_state_of(prior), payment);
  if (early.op === "duplicate") await requeue(prior);
  if (early.op !== "settle") return early;

  const rates = await settle_rates(payment);
  const sttl = to_settlement(payment, rates, new Date().toISOString());
  await alert_all(sttl.warnings);

  // what arrived, not the quote or an earlier confirming's figure — an
  // underpayment is accepted as a donation of it too
  const rate = await settle_upusd(payment, prior);
  const paid = {
    amount: paid_amount(payment, prior, nowpayments.is_sandbox),
    currency: prior.currency,
    upusd: rate.upusd,
  } satisfies IDonationUpdate;

  const result = calc_donation_settle({
    kind: "one-time",
    order_id: prior.id,
    prior: { ...prior, ...paid },
    settlement: sttl.value,
  });
  if (result.op !== "update") {
    throw new Error(`unexpected ${result.op} for nowpayments one-time`);
  }

  // the settlement upsert's arbiter is donation_id, so a concurrent delivery of
  // this payment updates the same row in place — the sttl_id unique index never
  // fires here, and only the lock serializes the two
  const locked = await db.transaction(async (tx) => {
    const state = await donation_settle_state_locked(tx, result.order_id);
    if (!state) throw new Error(`donation ${result.order_id} not found`);
    // the caller's unlocked read saw no hold; a wrong-asset ipn may have marked one since
    if (await is_held(tx, result.order_id)) {
      return {
        now: { op: "ignored", id: result.order_id, why: "held" } as const,
        row: undefined,
      };
    }
    const now = settle_blocked(result.order_id, state, payment);
    if (now.op === "duplicate") {
      const row = await donation_by_sttl_id(payment.payment_id.toString(), tx);
      return { now, row };
    }
    if (now.op !== "settle") return { now, row: undefined };
    await donation_update(tx, result.order_id, { ...paid, ...result.patch });
    // last in the transaction: it takes the partner tenant's event lock
    const coin = amnt_sum(paid.amount);
    const events = await settle_arrival(tx, {
      donation_id: result.order_id,
      coin: paid.currency,
      coin_amount: coin_str(coin),
      usd: coin / paid.upusd,
      valued_by: rate.valued_by,
    });
    return { now, row: undefined, events };
  });

  if (locked.now.op === "duplicate") await requeue(locked.row);
  if (locked.now.op !== "settle") return locked.now;

  await push_events(locked.events ?? []);
  await enqueue(...result.msgs);
  return { op: "settled", id: result.order_id, late: locked.now.late };
};

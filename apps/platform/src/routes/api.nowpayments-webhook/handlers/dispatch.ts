import { type IDonation, reversed_statuses } from "@/donations";
import type { NP } from "@/nowpayments/types";
import type { INowpaymentsRecheckPayload } from "@/queue";
import {
  donation_get,
  donation_hold_mark,
  settle_state_of,
} from "$/pg/queries/donation";
import { alert } from "./alert";
import { handle_confirming } from "./confirming";
import { handle_failed } from "./failed";
import { look_up } from "./lookup";
import { type INotice, notify } from "./notice";
import { type IPayment, log_ipn, ref_of } from "./payment";
import { handle_refund } from "./refund";
import { handle_repeat } from "./repeat";
import { handle_settled } from "./settled";
import { transition } from "./status";
import { write_on } from "./write";

const carries_amount = new Set<NP.Payment.Status>([
  "confirming",
  "finished",
  "partially_paid",
]);

const ORDER = { repeat: false };

const is_closed = (d: IDonation): boolean =>
  d.status === "settled" ||
  (reversed_statuses as readonly string[]).includes(d.status);

const upper = (code: string | null | undefined) =>
  code ? code.toUpperCase() : "?";

const amounts = (p: IPayment) =>
  `paid:${p.actually_paid} ${upper(p.pay_currency)} outcome:${p.outcome_amount} ${upper(p.outcome_currency)}`;

/**
 * one per payment and status: the hold is usually marked at `confirming`,
 * whose amounts are not yet final, so the final status sends its own
 */
const held_notice = (p: IPayment, prior: IDonation, ref: string): INotice => {
  const provisional = p.payment_status === "confirming";
  return {
    key: `nowpayments-hold_${p.payment_id}_${p.payment_status}`,
    alert: {
      title: provisional
        ? "Deposit in another asset held"
        : `Held deposit in another asset ${p.payment_status}`,
      type: "ERROR",
      body:
        `${ref} ${amounts(p)} order:${prior.currency}. ` +
        (provisional
          ? "Amounts are provisional while confirming; a final notice follows. "
          : "Final amounts. ") +
        "Ipns never settle a held donation, a later finished for this payment included: " +
        "reconcile by hand against the NOWPayments dashboard, then settle or refund the donation " +
        "(open holds: donations where held_at is set and status isn't settled).",
    },
  };
};

const closed_notice = (
  p: IPayment,
  prior: IDonation,
  ref: string
): INotice => ({
  key: `nowpayments-closed-asset_${p.payment_id}`,
  alert: {
    title: "Deposit in another asset on a closed donation",
    type: "ERROR",
    body: `${ref} prior:${prior.status} ${p.payment_status} ${amounts(p)}`,
  },
});

/**
 * the signature proves only that the sender holds the ipn secret, so a notice
 * says which payment to look up and nothing it claims is acted on but the fee.
 * throws `UnconfirmedError`, with nothing written, when the lookup can't bear
 * the notice out yet
 */
export async function dispatch(
  notice: INowpaymentsRecheckPayload,
  timeout_ms?: number
): Promise<void> {
  // dashboard-created payments carry `order_id: null` — nothing of ours to settle
  if (!notice.order_id) return log_ipn(notice, "no order_id");

  // steps between `confirming`, which confirms the row, and the final status:
  // neither writes anything, so neither is worth a lookup or its re-checks
  if (
    notice.payment_status === "confirmed" ||
    notice.payment_status === "sending"
  ) {
    return log_ipn(notice, "unhandled");
  }

  const payment = await look_up(notice, timeout_ms);
  if (!payment) return;
  const status = payment.payment_status;
  const ref = ref_of(payment);

  const prior = await donation_get(payment.order_id);
  if (!prior) return log_ipn(payment, "donation not found");

  // a wrong-asset deposit reports `actually_paid` in the asset that arrived,
  // which recorded against the order's currency misstates the gift. what a
  // deposit reports back once ops process it in the dashboard is unknown, so
  // no later ipn settles a hold — the mark pages ops to settle it by hand
  if (
    carries_amount.has(status) &&
    payment.pay_currency.toUpperCase() !== prior.currency
  ) {
    log_ipn(payment, "wrong asset held");
    // built before the mark: a body that throws after it commits loses the notice
    const held = held_notice(payment, prior, ref);
    const closed = closed_notice(payment, prior, ref);
    if (await donation_hold_mark(prior.id, payment.pay_currency)) {
      return notify(held);
    }
    // the mark refuses a closed row or one already held. a hold ops already
    // closed by hand needs nothing more
    if (!is_closed(prior)) return notify(held);
    if (!prior.hold) return notify(closed);
    return log_ipn(payment, "wrong asset on a closed hold");
  }

  // ahead of the hold: a repeated deposit in the order's asset is money of its
  // own, recorded as a separate donation that never writes the held order row
  if (payment.parent_payment_id != null) {
    return handle_repeat(payment, prior);
  }

  // a hold is per donation and closes only by hand — any payment on its order
  // settling it would drop the row out of the open-holds query unreconciled
  if (prior.hold) return log_ipn(payment, `held, ${status} not applied`);

  const action = transition(settle_state_of(prior), payment, ORDER);
  switch (action.op) {
    case "ignore":
      return log_ipn(payment, action.why);

    case "record": {
      const now = await write_on(prior.id, payment, ORDER, "record", {
        via_extra: payment.payment_id.toString(),
      });
      return log_ipn(
        payment,
        now.op === "record" ? "waiting" : `waiting, ${now.op}`
      );
    }

    case "confirm": {
      const now = await handle_confirming(payment, prior);
      return log_ipn(
        payment,
        now.op === "confirm" ? "confirming" : `confirming, ${now.op}`
      );
    }

    case "expire": {
      const now = await write_on(
        prior.id,
        payment,
        ORDER,
        "expire",
        { status: "expired" },
        { type: "payment.expired", reason: "deposit_expired" }
      );
      return log_ipn(
        payment,
        now.op === "expire" ? "expired" : `expired, ${now.op}`
      );
    }

    case "fail": {
      const now = await handle_failed(payment, prior);
      return log_ipn(
        payment,
        now.op === "fail" ? "failed" : `failed, ${now.op}`
      );
    }

    case "refund": {
      const now = await handle_refund(prior, payment, ORDER);
      if (now.op !== "refund") return log_ipn(payment, `refunded, ${now.op}`);
      log_ipn(payment, `refunded prior:${prior.status}`);
      // a settled donation already sent its receipt
      if (now.was_settled) {
        await alert({ title: "Settled donation refunded", body: ref });
      }
      return;
    }

    case "settle":
    case "duplicate":
    case "refuse":
      return settle(payment, prior, ref);

    default:
      action satisfies never;
  }
}

async function settle(
  payment: IPayment,
  prior: IDonation,
  ref: string
): Promise<void> {
  const res = await handle_settled(payment, prior);
  switch (res.op) {
    case "duplicate":
      return log_ipn(payment, "already settled");
    case "ignored":
      return log_ipn(payment, res.why);
    case "refused":
      log_ipn(payment, `settle refused prior:${prior.status}`);
      // funds arrived for a donation we no longer consider open
      await alert({
        title: "Payment settled on a closed donation",
        type: "ERROR",
        body: `${ref} prior:${prior.status}`,
      });
      return;
    case "settled": {
      log_ipn(payment, "settled");
      const partial = payment.payment_status === "partially_paid";
      const title = partial
        ? "Donation settled (partially paid)"
        : "Donation settled";
      const body = partial
        ? `${ref} paid:${payment.actually_paid} of ${payment.pay_amount} ${payment.pay_currency.toUpperCase()}`
        : ref;
      await alert({
        title: res.late ? `${title} late, over ${prior.status}` : title,
        body,
        fields: [
          {
            name: "outcome",
            value: `${payment.outcome_amount} ${payment.outcome_currency.toUpperCase()}`,
          },
        ],
      });
      return;
    }
    default:
      res satisfies never;
  }
}

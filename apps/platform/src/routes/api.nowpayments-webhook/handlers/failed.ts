import { donation_error as email } from "emails";
import { report_error } from "#/errors/report";
import type { IDonation } from "@/donations";
import type { NP } from "@/nowpayments/types";
import { send_email } from "$/email";
import { np } from "$/kit/nowpayments";
import { push_events } from "$/partner/events";
import { emit_payment_event } from "$/partner/payment-events";
import { db } from "$/pg/db";
import {
  donation_settle_state_locked,
  donation_update,
} from "$/pg/queries/donation";
import { alert, alert_all } from "./alert";
import { fee_usd, ref_of } from "./payment";
import { settle_rates } from "./rates";
import { type Action, transition } from "./status";

const ORDER = { repeat: false };

/**
 * reasons:
 *  - paid below minimum amount
 *  - ???
 *
 * the donor is emailed once, only by the delivery whose locked write moved the
 * row to `failed`; that write also tells a partner site's donation
 * `payment.failed`.
 */
export async function handle_failed(
  payment: NP.PaymentPayload,
  order: IDonation
): Promise<Action> {
  const rates = await settle_rates(payment);
  const fee = fee_usd(payment, rates.fee_usdpu);
  await alert_all(fee.warnings);

  // ops reprocesses it, so the donor is not told it failed and the row stays
  // open for the `finished` that follows
  const reprocessing_net = payment.actually_paid_at_fiat - 2 * fee.value;
  if (reprocessing_net > 0) {
    await alert({
      title: "Failed payment can be reprocessed",
      body: `${ref_of(payment)} net:${reprocessing_net}`,
    });
    return { op: "ignore", why: "reprocessable" };
  }

  // before the write: a throw after it would redeliver onto a `failed` row,
  // which never emails
  const pay = await np.min_amount(payment.pay_currency);
  const failure_reason =
    payment.actually_paid < pay.min
      ? `Paid amount: ${payment.actually_paid} ${payment.pay_currency} is less than the minimum processing amount: ${pay.min} ${payment.pay_currency}`
      : "Unknown error occurred";

  const { now, events } = await db.transaction(async (tx) => {
    const state = await donation_settle_state_locked(tx, order.id);
    const now = transition(state ?? null, payment, ORDER);
    if (now.op !== "fail") return { now, events: [] };
    await donation_update(tx, order.id, { status: "failed" });
    // last in the transaction: it takes the partner tenant's event lock
    const events = await emit_payment_event(tx, {
      donation_id: order.id,
      type: "payment.failed",
      reason: "payment_failed",
    });
    return { now, events };
  });
  if (now.op !== "fail") return now;
  await push_events(events);

  const x: email.IData = {
    recipient_name: order.to_name,
    donor_first_name: order.from_name?.split(" ")[0] ?? "Donor",
    error_message: failure_reason,
  };
  const { node, subject } = email.template(x);

  // after the write, for the same reason: a send failure is reported rather
  // than retried
  await send_email({ node, subject, to: [order.from_email] })
    .then((res) => console.info("sent failure message", res.data?.id))
    .catch((err) =>
      report_error(err, { payment_id: payment.payment_id, order_id: order.id })
    );

  return now;
}

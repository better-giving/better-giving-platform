import { tokens_map } from "@better-giving/crypto";
import { donation_error as email } from "emails";
import type { IDonation } from "@/donations";
import { report_error } from "@/errors/report";
import { ru_vdec, snap } from "@/helpers/decimal";
import { from_full } from "@/helpers/name";
import { checkout_min } from "@/nowpayments/min";
import type { NP } from "@/nowpayments/types";
import { pinned_usdpu } from "@/nowpayments/usdpu";
import { send_email } from "$/email";
import { np } from "$/kit/nowpayments";
import { alert, alert_all } from "./alert";
import { fee_usd, ref_of } from "./payment";
import { settle_rates } from "./rates";
import type { Action } from "./status";
import { write_on } from "./write";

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
  const currency = payment.pay_currency.toUpperCase();
  const { min } = checkout_min(pay);
  const usdpu = pinned_usdpu(currency) ?? snap(pay.min_usd / pay.min);
  const precision = tokens_map[currency]?.precision ?? Number.POSITIVE_INFINITY;
  const failure: Pick<email.IData, "reason" | "below_minimum"> =
    payment.actually_paid < pay.min
      ? {
          reason: "The amount paid is less than the minimum we can process.",
          below_minimum: {
            paid: { value: payment.actually_paid, currency },
            minimum: { value: +ru_vdec(min, usdpu, precision), currency },
          },
        }
      : { reason: "Unknown error occurred" };

  const now = await write_on(
    order.id,
    payment,
    { repeat: false },
    "fail",
    { status: "failed" },
    { type: "payment.failed", reason: "payment_failed" }
  );
  if (now.op !== "fail") return now;

  const x: email.IData = {
    recipient_name: order.to_name,
    donor_first_name: from_full(order.from_name).fn ?? "Donor",
    ...failure,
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

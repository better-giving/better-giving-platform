import { donation_error as email } from "emails";
import type Stripe from "stripe";
import type { IMetadata } from "@/stripe";
import { send_email } from "$/email";
import { stripe } from "$/kit/stripe";
import { push_events } from "$/partner/events";
import { emit_payment_event } from "$/partner/payment-events";
import { db } from "$/pg/db";
import {
  donation_get,
  donation_settle_state_locked,
} from "$/pg/queries/donation";

const is_bank = (pi: Stripe.PaymentIntent) =>
  pi.payment_method_types?.includes("us_bank_account") === true ||
  pi.last_payment_error?.payment_method?.type === "us_bank_account";

/**
 * tells the partner site that made a one-time payment that it failed, once
 * (a repeat of this delivery writes nothing; any other donation writes
 * nothing). no change of ours is reported here, only the processor's word, so
 * a failed write is not recoverable from our state: it throws, and stripe
 * redelivers the event until it is written. a payment settled meanwhile is
 * not told failed: stripe does not order events, and a failed attempt the
 * donor retried past can land after the success. the row lock waits out a
 * settle in flight
 */
async function tell_partner(order_id: string, reason: string) {
  const msgs = await db.transaction(async (tx) => {
    const state = await donation_settle_state_locked(tx, order_id);
    if (state?.sttl_id) return [];
    return emit_payment_event(tx, {
      donation_id: order_id,
      type: "payment.failed",
      reason,
    });
  });
  await push_events(msgs);
}

/** sends an email to donor as to why the payment failed */
export async function handle_intent_failed(
  data: Stripe.PaymentIntentPaymentFailedEvent.Data
) {
  const err = data.object.last_payment_error;
  // subs pi metadata is empty object: an off-session charge no form showed
  const is_subs = Object.keys(data.object.metadata).length === 0;
  // a one-time card error was already shown on the form, and the donor can
  // retry it on the same intent. a bank debit that bounced is not retried
  // there: it is final, so a partner site is told even though the donor is
  // not mailed
  if (err?.type === "card_error" && !is_subs) {
    if (is_bank(data.object)) {
      await tell_partner(data.object.metadata.order_id, err.message ?? "bank");
    }
    return;
  }
  const meta = await (async (pi) => {
    // retrieve from invoice
    if (is_subs) {
      const { data: ips } = await stripe.invoicePayments.list({
        payment: { payment_intent: pi.id, type: "payment_intent" },
        expand: ["data.invoice"],
      });
      const inv = ips[0]?.invoice;
      if (!inv || typeof inv === "string" || inv.deleted)
        throw "missing invoice";
      // stripe retries a failed invoice, each attempt failing its own intent:
      // the donor hears about the first
      if (inv.attempt_count > 1) return null;
      const m = inv.parent?.subscription_details?.metadata as IMetadata | null;
      if (!m) throw "missing invoice metadata";
      return m;
    }
    return pi.metadata as unknown as IMetadata;
  })(data.object);
  if (!meta) return;

  // `meta` only carries the order id — donor identity is on the order row
  const order = await donation_get(meta.order_id);
  if (!order) throw new Error(`Order ${meta.order_id} not found`);

  if (!is_subs) await tell_partner(order.id, err?.message ?? "payment_failed");

  const x: email.IData = {
    recipient_name: order.to_name,
    // `??` would let a blank or space-led name through as an empty greeting
    donor_first_name: order.from_name?.trim().split(/\s+/)[0] || "Donor",
    error_message: `Payment Intent ID ${data.object.id} failed due to: ${
      err?.message ?? "Stripe error"
    }`,
  };
  const { node, subject } = email.template(x);

  await send_email({ node, subject, to: [order.from_email] });
}

import { donation_error as email } from "emails";
import type Stripe from "stripe";
import { report_error } from "#/errors/report";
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

/** sends an email to donor as to why the payment failed */
export async function handle_intent_failed(
  data: Stripe.PaymentIntentPaymentFailedEvent.Data
) {
  const err = data.object.last_payment_error;
  // subs pi metadata is empty object: an off-session charge no form showed
  const is_subs = Object.keys(data.object.metadata).length === 0;
  // a one-time card error was already shown on the form
  if (err?.type === "card_error" && !is_subs) return;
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

  // a one-time payment that failed past the form (a bank debit that bounced)
  // is told to the partner site that made it. the donation row is untouched:
  // no change of ours is reported, only the processor's word. a partner
  // payment alone writes it, and a repeat of this delivery writes nothing
  if (!is_subs) {
    try {
      const msgs = await db.transaction(async (tx) => {
        // stripe does not order events: a failed attempt the donor retried
        // past can land after the success, and would take the later seq. the
        // row lock waits out a settle in flight, so its settlement is read
        const state = await donation_settle_state_locked(tx, order.id);
        if (state?.sttl_id) return [];
        return emit_payment_event(tx, {
          donation_id: meta.order_id,
          type: "payment.failed",
          reason: err?.message ?? "payment_failed",
        });
      });
      await push_events(msgs);
    } catch (e) {
      // the donor's mail below must still go
      report_error(e, { where: "partner-event", order_id: meta.order_id });
    }
  }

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

import { fromUnixTime } from "date-fns";
import { and, eq } from "drizzle-orm";
import { donation_error as email } from "emails";
import type Stripe from "stripe";
import type { IMetadata } from "@/stripe";
import { send_email } from "$/email";
import { stripe } from "$/kit/stripe";
import { push_events } from "$/partner/events";
import { emit_payment_event } from "$/partner/payment-events";
import { recurring_failed } from "$/partner/recurring";
import { db } from "$/pg/db";
import {
  donation_get,
  donation_settle_state_locked,
} from "$/pg/queries/donation";
import type { DbOrTx } from "$/pg/queries/helpers";
import { partner_events, partner_payments } from "$/pg/schema/partner";

// the bank debits lib/donations/helpers labels: a failed one is final, not a
// decline the form showed
const BANK_DEBITS = new Set<string>([
  "us_bank_account",
  "acss_debit",
  "au_becs_debit",
  "bacs_debit",
  "sepa_debit",
]);

/** an invoice no later attempt will charge: a failure read after it is stale */
const SETTLED_INVOICE = new Set<string>(["paid", "void", "uncollectible"]);

const charge_of = (pi: Stripe.PaymentIntent) =>
  typeof pi.latest_charge === "string"
    ? pi.latest_charge
    : pi.latest_charge?.id;

// the method that failed, not `payment_method_types`: an automatic intent
// lists every method the Dashboard enables, bank debit among them
const is_bank = (pi: Stripe.PaymentIntent) =>
  BANK_DEBITS.has(pi.last_payment_error?.payment_method?.type ?? "");

/** the nonprofit a partner site made this gift for; null for every other gift */
async function partner_npo(donation_id: string): Promise<number | null> {
  const [row] = await db
    .select({ npo_id: partner_payments.npo_id })
    .from(partner_payments)
    .where(eq(partner_payments.donation_id, donation_id));
  return row?.npo_id ?? null;
}

/** the dedupe key is the one `emit_payment_event` writes ($/partner/payment-events) */
async function failed_on_record(tx: DbOrTx, npo_id: number, id: string) {
  const [row] = await tx
    .select({ id: partner_events.id })
    .from(partner_events)
    .where(
      and(
        eq(partner_events.npo_id, npo_id),
        eq(partner_events.dedupe_key, `payment.failed:${id}`)
      )
    );
  return row !== undefined;
}

/**
 * tells the partner site that made a one-time payment that it failed, once
 * (a repeat of this delivery writes nothing); any other gift takes no lock and
 * writes nothing. no change of ours is reported here, only the processor's
 * word, so a lost write is not recoverable from our state: it throws, and
 * stripe redelivers the event until it is written. a payment settled
 * meanwhile is not told failed: stripe does not order events, and a failed
 * attempt the donor retried past can land after the success. the row lock
 * waits out a settle in flight
 */
async function tell_partner(order_id: string, reason: string) {
  const npo_id = await partner_npo(order_id);
  if (npo_id === null) return;
  const msgs = await db.transaction(async (tx) => {
    const state = await donation_settle_state_locked(tx, order_id);
    if (!state || state.sttl_id) return [];
    const msgs = await emit_payment_event(tx, {
      donation_id: order_id,
      type: "payment.failed",
      reason,
    });
    // a write that failed is reported and answers [], as a repeat does
    if (msgs.length === 0 && !(await failed_on_record(tx, npo_id, order_id))) {
      throw new Error(`payment.failed for ${order_id} was not written`);
    }
    return msgs;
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
      const m = inv.parent?.subscription_details?.metadata as IMetadata | null;
      // a partner site hears of every attempt while the invoice is unpaid:
      // stripe orders no events, so a failure can land after the retry that
      // paid it. an event write that fails throws, for stripe's redelivery
      if (m && inv.id && !SETTLED_INVOICE.has(inv.status ?? "")) {
        const msgs = await recurring_failed(db, {
          order_id: m.order_id,
          // stripe retries an invoice on its one intent: the charge is the
          // attempt, and the invoice's live count can be past it already
          attempt_id: `${inv.id}:${charge_of(pi) ?? pi.id}`,
          attempt_key: inv.id,
          attempt_count: inv.attempt_count,
          next_retry_at: inv.next_payment_attempt
            ? fromUnixTime(inv.next_payment_attempt).toISOString()
            : null,
          failed_at: new Date().toISOString(),
          reason: err?.message ?? "payment_failed",
        });
        await push_events(msgs);
      }
      // each retry of the invoice fails the same intent again, with a charge
      // of its own: the donor hears about the first
      if (inv.attempt_count > 1) return null;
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

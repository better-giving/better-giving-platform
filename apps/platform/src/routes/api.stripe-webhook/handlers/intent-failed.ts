import { fromUnixTime } from "date-fns";
import { and, eq } from "drizzle-orm";
import { donation_error as email } from "emails";
import type Stripe from "stripe";
import { from_full } from "@/helpers/name";
import { type IMetadata, stripe_error_reason } from "@/stripe";
import { send_email } from "$/email";
import { stripe } from "$/kit/stripe";
import { push_events } from "$/partner/events";
import { emit_payment_event } from "$/partner/payment-events";
import { recurring_failed } from "$/partner/recurring";
import { db } from "$/pg/db";
import {
  donation_get,
  donation_settle_state_locked,
  donation_update,
} from "$/pg/queries/donation";
import type { DbOrTx } from "$/pg/queries/helpers";
import { partner_events, partner_payments } from "$/pg/schema/partner";

// the bank debits @/donations/helpers labels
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

type FailedEvent = Pick<
  Stripe.PaymentIntentPaymentFailedEvent,
  "request" | "data"
>;

/**
 * whether a bank debit failed after the donor left the form, so no form showed
 * it. stripe raises the event on its own (no `request.id`) when the bank
 * returns the debit days later, or when the small deposit can't be sent; a bank
 * account refused on the form answers the form's own request. wrong deposit
 * codes are typed on stripe's page, once the form is behind the donor.
 *
 * the method is the one that failed, not `payment_method_types`: an automatic
 * intent lists every method the Dashboard enables, bank debit among them
 */
const bank_failed_later = ({ request, data }: FailedEvent) => {
  const err = data.object.last_payment_error;
  if (!BANK_DEBITS.has(err?.payment_method?.type ?? "")) return false;
  return (
    !request?.id ||
    err?.code === "payment_method_microdeposit_verification_attempts_exceeded"
  );
};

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
 * tells the partner site that made a one-time payment that it failed, once (a
 * repeat of this delivery changes nothing). answers whether a partner site
 * made the gift; any other gift takes no lock and writes nothing. a bank debit
 * that failed later also turns `failed`, in the event's transaction, so the
 * payment reads so when the event reaches the site. any other failure keeps
 * the status: the donor can still retry it on the form. a write that fails
 * throws, and stripe redelivers the event until it is written. a payment
 * settled meanwhile keeps its status and is not told failed: stripe does not
 * order events, and a failed attempt the donor retried past can land after the
 * success. the row lock waits out a settle in flight
 */
async function tell_partner(
  ev: FailedEvent,
  order_id: string
): Promise<boolean> {
  const npo_id = await partner_npo(order_id);
  if (npo_id === null) return false;
  const msgs = await db.transaction(async (tx) => {
    const state = await donation_settle_state_locked(tx, order_id);
    if (!state || state.sttl_id) return [];
    // `updated_at` dates the failure: a repeat leaves it
    if (bank_failed_later(ev) && state.status !== "failed") {
      await donation_update(tx, order_id, { status: "failed" });
    }
    const msgs = await emit_payment_event(tx, {
      donation_id: order_id,
      type: "payment.failed",
      reason:
        stripe_error_reason(ev.data.object.last_payment_error) ??
        "payment_failed",
    });
    // a write that failed is reported and answers [], as a repeat does
    if (msgs.length === 0 && !(await failed_on_record(tx, npo_id, order_id))) {
      throw new Error(`payment.failed for ${order_id} was not written`);
    }
    return msgs;
  });
  await push_events(msgs);
  return true;
}

/** sends an email to donor as to why the payment failed. a partner site mails
 * the donor of a one-time gift made there itself */
export async function handle_intent_failed(ev: FailedEvent) {
  const { data } = ev;
  const err = data.object.last_payment_error;
  // subs pi metadata is empty object: an off-session charge no form showed
  const is_subs = Object.keys(data.object.metadata).length === 0;
  // a one-time card error was already shown on the form, and the donor can
  // retry it on the same intent. a bank debit that fails later is a card error
  // too, but no form showed it: the partner site is told
  if (err?.type === "card_error" && !is_subs) {
    if (bank_failed_later(ev)) {
      await tell_partner(ev, data.object.metadata.order_id);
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
          reason: stripe_error_reason(err) ?? "payment_failed",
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

  if (!is_subs && (await tell_partner(ev, order.id))) return;

  const x: email.IData = {
    recipient_name: order.to_name,
    donor_first_name: from_full(order.from_name).fn ?? "Donor",
    reason: stripe_error_reason(err) ?? "Our payment processor gave no reason.",
    reference: data.object.id,
  };
  const { node, subject } = email.template(x);

  await send_email({ node, subject, to: [order.from_email] });
}

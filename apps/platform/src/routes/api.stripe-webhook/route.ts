import Stripe from "stripe";
import { report_error } from "#/errors/report";
import { msg } from "@/queue";
import { FIRST_PAYMENT_INCOMPLETE, type ISubUpdate } from "@/subscriptions";
import { stripe as stripe_env } from "$/env";
import { enqueue } from "$/kit/queue";
import { stripe } from "$/kit/stripe";
import { push_events } from "$/partner/events";
import { type RecurringEndReason, recurring_ended } from "$/partner/recurring";
import { db } from "$/pg/db";
import { agent_donation_expire } from "$/pg/queries/donation";
import {
  sub_cancel_reason_default,
  sub_reactivate_if,
  sub_update,
} from "$/pg/queries/subscription";
import type { Route } from "./+types/route";
import {
  handle_account_deauthorized,
  handle_account_updated,
  handle_charge_refunded,
  handle_dispute_closed,
  handle_dispute_opened,
  handle_intent_failed,
  handle_intent_requires_action,
  handle_refund_failed,
  handle_refund_updated,
  handle_setup_intent_failed,
  handle_setup_intent_succeeded,
} from "./handlers";
import { handle_intent_succeeded } from "./handlers/intent-suceeded";
import {
  handle_subscription_created,
  row_status,
} from "./handlers/subscription-created";
import { ReversalIncompleteError } from "./helpers/reversal-incomplete";
import { BalanceTxnNotReadyError } from "./helpers/settled";

/**
 * ended at stripe, so nothing left to cancel there — or incomplete, which
 * turns active if its first invoice is paid and otherwise expires there on
 * its own after 23h; a cancel would stop stripe collecting that invoice
 */
const NO_CANCEL_TO_QUEUE = new Set<Stripe.Subscription.Status>([
  "canceled",
  "incomplete_expired",
  "incomplete",
]);

/** stripe's reason for ending a sub; an unpaid one carries none until it's canceled */
const stripe_end_reason = (sub: Stripe.Subscription): string | null => {
  const details = sub.cancellation_details;
  const reason =
    details?.reason ?? (sub.status === "unpaid" ? "payment_failed" : null);
  if (!reason) return null;
  return details?.comment ? `${reason}: ${details.comment}` : reason;
};

/** a partner site's `recurring.ended` reason for an ended subscription row:
 * the donor's own cancel, retries run out or a first invoice never paid, or
 * else the processor ended it */
const partner_end_reason = (
  row: {
    status_cancel_reason?: string | null;
    cancel_requested_at?: string | null;
  },
  sub: Stripe.Subscription
): RecurringEndReason => {
  if (row.cancel_requested_at) return "donor_cancelled";
  if (
    sub.status === "incomplete_expired" ||
    row.status_cancel_reason?.startsWith("payment_failed")
  )
    return "payment_failed";
  return "processor_ended";
};

/** the first reason recorded stays (the donor's, an admin's, or an earlier stripe one) */
const record_end_reason = async (sub: Stripe.Subscription) => {
  const reason = stripe_end_reason(sub);
  if (reason) await sub_cancel_reason_default(db, sub.id, reason);
};

/** a connected account's own objects are not ours: of its events, only these
 * — what concerns its connection to us — are handled */
const CONNECT_EVENTS = new Set<Stripe.Event.Type>([
  "account.updated",
  "account.application.deauthorized",
]);

/** events from connected accounts reach a separate connect endpoint with its
 * own signing secret; both endpoints point here */
async function verify_event(
  body: string,
  signature: string
): Promise<Stripe.Event> {
  try {
    return await stripe.webhooks.constructEventAsync(
      body,
      signature,
      stripe_env.webhook_secret
    );
  } catch (err) {
    const connect_secret = stripe_env.connect_webhook_secret;
    if (
      !connect_secret ||
      !(err instanceof Stripe.errors.StripeSignatureVerificationError)
    ) {
      throw err;
    }
    return await stripe.webhooks.constructEventAsync(
      body,
      signature,
      connect_secret
    );
  }
}

/**
 * webhook signing logic inspired by stripe-node,
 * @see {@link https://github.com/stripe/stripe-node/blob/master/examples/webhook-signing/nextjs/app/api/webhooks/route.ts}
 */
export async function action({ request }: Route.ActionArgs) {
  const signature = request.headers.get("stripe-signature");
  if (!signature)
    return new Response("missing signature header", { status: 403 });

  const body = await request.text();

  try {
    // inside the try: constructEventAsync rejects on a bad signature, and that
    // must land in the catch below (reported + 4xx) instead of escaping as a 500.
    const stripe_event = await verify_event(body, signature);

    if (stripe_event.account && !CONNECT_EVENTS.has(stripe_event.type)) {
      return new Response(
        `connected account event not handled: ${stripe_event.type}`,
        { status: 200 }
      );
    }

    switch (stripe_event.type) {
      case "payment_intent.succeeded":
        await handle_intent_succeeded(stripe_event.data);
        break;
      case "setup_intent.succeeded":
        await handle_setup_intent_succeeded(stripe_event.data);
        break;
      case "payment_intent.payment_failed":
        await handle_intent_failed(stripe_event.data);
        break;
      case "setup_intent.setup_failed":
        await handle_setup_intent_failed(stripe_event.data);
        break;
      case "payment_intent.requires_action":
      case "setup_intent.requires_action":
        if (
          stripe_event.data.object.next_action?.type !==
          "verify_with_microdeposits"
        ) {
          return new Response(
            `requires_action next action type not supported: ${stripe_event.type}`,
            { status: 201 }
          );
        }
        await handle_intent_requires_action(stripe_event.data.object);
        break;
      case "customer.subscription.created": {
        await handle_subscription_created(stripe_event.data);
        break;
      }
      case "customer.subscription.updated": {
        // events arrive out of order: a late past_due must not undo a recovery
        const sub = await stripe.subscriptions.retrieve(
          stripe_event.data.object.id
        );
        const period_end = sub.items.data[0]?.current_period_end;
        const status = row_status(sub.status);
        const update: ISubUpdate = {
          next_billing: period_end
            ? new Date(period_end * 1000).toISOString()
            : new Date().toISOString(),
          updated_at: new Date().toISOString(),
          ...(status && { status }),
        };
        // before the update, whose row carries the reason into the queued cancel
        if (status === "inactive") await record_end_reason(sub);
        if (sub.status === "active") {
          await sub_reactivate_if(db, sub.id, FIRST_PAYMENT_INCOMPLETE);
        }
        const { row } = await sub_update(db, sub.id, update);
        // an inactive row whose sub lives on at stripe is cancelled there: unpaid
        // (retries exhausted), or a cancel we queued that never landed and still
        // charges. on every delivery, since a failed enqueue is redelivered onto
        // a row already inactive; the dedupe id collapses the repeats
        if (row?.status === "inactive" && !NO_CANCEL_TO_QUEUE.has(sub.status)) {
          await enqueue(msg("sub-deactivated", row));
        }
        // a first invoice never paid in its window ends the subscription
        // here, with no `customer.subscription.deleted` promised for it
        if (sub.status === "incomplete_expired") {
          await push_events(
            await recurring_ended(db, {
              subscription_id: sub.id,
              lapsed: true,
              reason: "payment_failed",
            })
          );
        }
        console.info({
          event: "stripe_subscription_updated",
          provider: "stripe",
          type: stripe_event.type,
          stripe_event_id: stripe_event.id,
          subscription_id: sub.id,
          current_period_end: period_end,
        });
        break;
      }
      case "customer.subscription.deleted": {
        // already ended at stripe, so nothing to cancel there
        const sub = stripe_event.data.object;
        await record_end_reason(sub);
        const { row } = await sub_update(db, sub.id, { status: "inactive" });
        // it can land before the handler that writes the row: stripe
        // redelivers on a non-2xx, by when the row is there to end
        if (!row) {
          return new Response(`subscription row not found: ${sub.id}`, {
            status: 404,
          });
        }
        // the row's first reason says why: a cancel queued after retries ran
        // out still reaches stripe as a requested cancel
        const reason = partner_end_reason(row, sub);
        await push_events(
          await recurring_ended(db, {
            subscription_id: sub.id,
            lapsed: reason === "payment_failed",
            reason,
          })
        );
        break;
      }
      case "checkout.session.expired": {
        const session = stripe_event.data.object;
        const order_id = session.metadata?.order_id;
        if (order_id) await agent_donation_expire(order_id, session.id);
        break;
      }
      case "charge.refunded":
        await handle_charge_refunded(stripe_event);
        break;
      case "refund.failed":
        await handle_refund_failed(stripe_event);
        break;
      case "refund.updated":
        await handle_refund_updated(stripe_event);
        break;
      case "charge.dispute.created":
      case "charge.dispute.funds_withdrawn":
        await handle_dispute_opened(stripe_event);
        break;
      case "charge.dispute.closed":
        await handle_dispute_closed(stripe_event);
        break;
      case "account.updated":
        if (!(await handle_account_updated(stripe_event))) {
          console.info({
            event: "stripe_webhook_ignored",
            provider: "stripe",
            type: stripe_event.type,
            stripe_event_id: stripe_event.id,
          });
        }
        break;
      case "account.application.deauthorized": {
        const out = await handle_account_deauthorized(stripe_event);
        const ignored = {
          event: "stripe_webhook_ignored",
          provider: "stripe",
          type: stripe_event.type,
          stripe_event_id: stripe_event.id,
          reason: out.status,
        };
        if (out.status === "stale") {
          console.info({ ...ignored, npo_id: out.npo_id });
        } else if (out.status === "reg_stale") {
          console.info({ ...ignored, reg_id: out.reg_id });
        } else if (out.status === "unknown") {
          console.info(ignored);
        }
        break;
      }
      default:
        return new Response(`Unhandled event type: ${stripe_event.type}`, {
          status: 201,
        });
    }

    return new Response("Received", { status: 200 });
  } catch (err) {
    // fx-converted charges: balance_transaction not yet populated. 5xx so
    // stripe redelivers on its own backoff schedule, by which time it'll be
    // ready. don't report — expected transient state.
    if (err instanceof BalanceTxnNotReadyError) {
      return new Response(err.message, { status: 503 });
    }
    // the handler queued ops' notice and process_refund reported each failed
    // dist, so unreported: the redelivery retries the dists left
    if (err instanceof ReversalIncompleteError) {
      return new Response(err.message, { status: 503 });
    }
    // stripe's own api failing a call we made: its redelivery is the retry
    if (
      err instanceof Stripe.errors.StripeRateLimitError ||
      err instanceof Stripe.errors.StripeAPIError ||
      err instanceof Stripe.errors.StripeConnectionError
    ) {
      console.warn({
        event: "stripe_api_transient",
        provider: "stripe",
        error_type: err.type,
        message: err.message,
      });
      return new Response(err.message, { status: 503 });
    }
    // a signature that doesn't verify is a config problem (wrong
    // STRIPE_WEBHOOK_SECRET or STRIPE_CONNECT_WEBHOOK_SECRET, body mutated
    // before it reached us), not a bad event. permanent, so 400 — retries
    // can't fix it — but still reported so a mis-set secret is visible instead
    // of looking like no traffic.
    if (err instanceof Stripe.errors.StripeSignatureVerificationError) {
      report_error(err);
      return new Response(
        `stripe signature verification failed: ${err.message}`,
        {
          status: 400,
        }
      );
    }
    const error_message = err instanceof Error ? err.message : String(err);
    report_error(err);
    return new Response(error_message, { status: 400 });
  }
}

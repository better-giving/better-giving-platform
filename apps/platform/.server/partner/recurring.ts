import { and, eq, isNull, sql } from "drizzle-orm";
import Stripe from "stripe";
import { resp } from "@/helpers/https";
import { msg } from "@/queue";
import type { IMsg } from "@/queue/types";
import { FIRST_PAYMENT_INCOMPLETE } from "@/subscriptions";
import type { Db } from "../pg/db";
import type { DbOrTx } from "../pg/queries/helpers";
import { sub_update } from "../pg/queries/subscription";
import { donations } from "../pg/schema/donation";
import {
  type IPartnerFailedAttempt,
  partner_payments,
  partner_recurring,
} from "../pg/schema/partner";
import { subscriptions } from "../pg/schema/subscription";
import { emit_event, guarded, push_events } from "./events";
import { CHARGE, payment_of } from "./payment-read";
import { problem } from "./problem";

type Row = typeof partner_recurring.$inferSelect;

const iso = (t: string | Date | null) =>
  t === null ? null : new Date(t).toISOString();

/** the wire's *Recurring gift* */
async function body_of(tx: DbOrTx, rec: Row) {
  const [plan] = await tx
    .select({ amount: partner_payments.amount })
    .from(partner_payments)
    .where(
      and(
        eq(partner_payments.npo_id, rec.npo_id),
        eq(partner_payments.gift_id, rec.gift_id)
      )
    );
  return {
    id: rec.id,
    gift_id: rec.gift_id,
    customer_id: rec.customer_id,
    state: rec.state,
    interval: rec.interval,
    amount: plan?.amount,
    next_charge_at: iso(rec.next_charge_at),
    latest_payment_id: rec.latest_payment_id,
    ended_at: iso(rec.ended_at),
    ...(rec.failed_attempt && { failed_attempt: rec.failed_attempt }),
  };
}

const no_store = (body: object) =>
  resp.json(body, 200, { "cache-control": "no-store" });

async function own(db: DbOrTx, npo_id: number, id: string) {
  const [rec] = await db
    .select()
    .from(partner_recurring)
    .where(
      and(eq(partner_recurring.npo_id, npo_id), eq(partner_recurring.id, id))
    );
  return rec ?? null;
}

/** `GET /recurring/{id}`: the key's own nonprofit's recurring gift only */
export async function read_recurring(
  db: Db,
  npo_id: number,
  id: string
): Promise<Response> {
  const rec = await own(db, npo_id, id);
  if (!rec) return problem("not_found");
  return no_store(await body_of(db, rec));
}

/** the setup intent a stripe recurring gift's token is the secret of */
const setup_intent_of = (token: string): string | null =>
  /^(seti_[^_]+)_secret_/.exec(token)?.[1] ?? null;

/** stops what could still charge the donor: a subscription is cancelled at
 * its processor the way a donor's dashboard cancel is (queued, retried, and
 * ops told when the processor refuses); a stripe gift with no subscription
 * yet has its setup intent cancelled, so it can never make one. a paypal one
 * still awaiting approval is cancelled when its activation lands.
 *
 * the row writes go in the caller's transaction and the processor calls are
 * returned to run after it commits: a processor-side stop must never land for
 * a gift whose ending rolled back. one that fails after the commit is held by
 * the webhooks, which make no subscription for an ended gift */
async function stop_billing(
  tx: DbOrTx,
  rec: Row,
  token: string
): Promise<() => Promise<void>> {
  const [order] = await tx
    .select({ sub_id: donations.subscription_id })
    .from(donations)
    .where(eq(donations.id, rec.order_id));
  // the order names its subscription only from the first settled charge; a
  // paypal gift's customer_id is its subscription from approval on (a stripe
  // one's is a customer, which no subscription row is keyed by)
  const sub_id = order?.sub_id ?? rec.customer_id;
  const [sub] = await tx
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.id, sub_id));
  if (sub) {
    const { row, prev_status } = await sub_update(tx, sub.id, {
      status: "inactive",
      status_cancel_reason: "cancelled by the partner site",
    });
    const live =
      prev_status === "active" ||
      sub.status_cancel_reason === FIRST_PAYMENT_INCOMPLETE;
    return async () => {
      if (!row || !live) return;
      const { enqueue } = await import("../kit/queue");
      await enqueue(msg("sub-deactivated", row));
    };
  }
  const seti = setup_intent_of(token);
  return async () => {
    if (seti) await cancel_setup_intent(seti);
  };
}

async function cancel_setup_intent(seti: string) {
  // loaded on use, as the queue is: the webhooks that write this module's
  // events must not need the stripe client's env
  const { stripe } = await import("../kit/stripe");
  await stripe.setupIntents.cancel(seti).catch((err) => {
    // already cancelled, or already confirmed: a confirmed one's subscription,
    // not recorded yet, is not stopped here
    if (
      err instanceof Stripe.errors.StripeInvalidRequestError &&
      err.code === "setup_intent_unexpected_state"
    ) {
      return;
    }
    throw err;
  });
}

/** `POST /recurring/{id}/cancel`: ends the gift at once and answers when it
 * ended. a repeat answers the same `ended_at` and stops nothing again */
export async function cancel_recurring(
  db: Db,
  npo_id: number,
  id: string
): Promise<Response> {
  const rec = await own(db, npo_id, id);
  if (!rec) return problem("not_found");
  const answer = (ended_at: string | Date) =>
    no_store({ id, ended_at: iso(ended_at) });
  if (rec.ended_at) return answer(rec.ended_at);

  const [plan] = await db
    .select({ response: partner_payments.response })
    .from(partner_payments)
    .where(
      and(
        eq(partner_payments.npo_id, npo_id),
        eq(partner_payments.gift_id, rec.gift_id)
      )
    );
  const { ended_at, msgs, stop } = await db.transaction(async (tx) => {
    // the setup-intent webhook records the subscription under this lock: the
    // cancel waits for it and then stops the subscription it sees, or ends
    // first and the webhook stops what it just made
    await tx
      .select({ id: partner_recurring.id })
      .from(partner_recurring)
      .where(eq(partner_recurring.id, id))
      .for("update");
    const stop = await stop_billing(
      tx,
      rec,
      plan?.response?.client.token ?? ""
    );
    const msgs = await end(tx, rec, "ended", "cancelled");
    const [now] = await tx
      .select({ ended_at: partner_recurring.ended_at })
      .from(partner_recurring)
      .where(eq(partner_recurring.id, id));
    return { ended_at: now?.ended_at ?? new Date(), msgs, stop };
  });
  await stop();
  await push_events(msgs);
  return answer(ended_at);
}

/** ends the gift once: the first ending's time and reason stand, and its
 * event is written once */
async function end(
  tx: DbOrTx,
  rec: Row,
  state: "ended" | "lapsed",
  reason: string
): Promise<IMsg[]> {
  const [ended] = await tx
    .update(partner_recurring)
    .set({ state, ended_at: sql`now()`, end_reason: reason })
    .where(
      and(eq(partner_recurring.id, rec.id), isNull(partner_recurring.ended_at))
    )
    .returning();
  const now = ended ?? (await own(tx, rec.npo_id, rec.id));
  if (!now) return [];
  return guarded(tx, async (sp) =>
    emit_event(sp, {
      npo_id: now.npo_id,
      type: "recurring.ended",
      dedupe_key: `recurring.ended:${now.id}`,
      data: { ...(await body_of(sp, now)), reason: now.end_reason ?? reason },
    })
  );
}

type Of = { order_id: string } | { subscription_id: string };

/** the partner recurring gift whose order is the one named, or whose order
 * the subscription bills; null for every other subscription */
async function recurring_of(tx: DbOrTx, of: Of): Promise<Row | null> {
  if ("order_id" in of) {
    const [rec] = await tx
      .select()
      .from(partner_recurring)
      .where(eq(partner_recurring.order_id, of.order_id));
    return rec ?? null;
  }
  const [hit] = await tx
    .select({ rec: partner_recurring })
    .from(partner_recurring)
    .innerJoin(donations, eq(donations.id, partner_recurring.order_id))
    .where(eq(donations.subscription_id, of.subscription_id));
  return hit?.rec ?? null;
}

/** whether a partner site asked for this subscription's order */
export const is_partner_recurring = async (tx: DbOrTx, of: Of) =>
  (await recurring_of(tx, of)) !== null;

/** whether the partner site already ended the gift this order opened */
export const partner_recurring_ended = async (tx: DbOrTx, of: Of) =>
  !!(await recurring_of(tx, of))?.ended_at;

/** call in the transaction that records the order's new subscription: locks
 * the order's partner gift, and when the site ended it meanwhile, marks the
 * subscription inactive and returns its stop at the processor to run after the
 * commit, as a cancel does. a no-op for any other order */
export async function stop_if_ended(
  tx: DbOrTx,
  order_id: string
): Promise<() => Promise<void>> {
  const [rec] = await tx
    .select()
    .from(partner_recurring)
    .where(eq(partner_recurring.order_id, order_id))
    .for("update");
  if (!rec?.ended_at) return async () => {};
  // the subscription is recorded on the order in this transaction, so no
  // setup intent is left to cancel
  return stop_billing(tx, rec, "");
}

/**
 * a collection of a partner's recurring gift settled as `donation_id` (the
 * order itself on the first, a donation of its own after): it becomes a
 * payment of the gift, which turns active, and `recurring.charged` is
 * written, once per collection. call it in the settle's transaction; it never
 * throws, and any other subscription writes nothing
 */
export async function recurring_charged(
  tx: DbOrTx,
  a: { order_id: string; donation_id: string; next_charge_at?: string | null }
): Promise<IMsg[]> {
  return guarded(tx, async (sp) => {
    const rec = await recurring_of(sp, { order_id: a.order_id });
    if (!rec) return [];
    if (a.donation_id !== a.order_id) {
      const [plan] = await sp
        .select()
        .from(partner_payments)
        .where(
          and(
            eq(partner_payments.npo_id, rec.npo_id),
            eq(partner_payments.gift_id, rec.gift_id)
          )
        );
      if (!plan?.response) return [];
      await sp
        .insert(partner_payments)
        .values({
          npo_id: rec.npo_id,
          gift_id: `${rec.gift_id}${CHARGE}${a.donation_id}`,
          fingerprint: plan.fingerprint,
          method: plan.method,
          currency: plan.currency,
          amount: plan.amount,
          attribution: plan.attribution,
          donation_id: a.donation_id,
          recurring_id: rec.id,
          response: { id: a.donation_id, client: plan.response.client },
        })
        .onConflictDoNothing();
    }
    const [now] = await sp
      .update(partner_recurring)
      .set({
        // an ended gift stays ended: a collection that was already under way
        // still reports
        state: sql`case when ${partner_recurring.ended_at} is null then 'active' else ${partner_recurring.state} end`,
        latest_payment_id: a.donation_id,
        failed_attempt: null,
        ...(a.next_charge_at && { next_charge_at: a.next_charge_at }),
      })
      .where(eq(partner_recurring.id, rec.id))
      .returning();
    const payment = await payment_of(sp, rec.npo_id, a.donation_id);
    if (!now || !payment) return [];
    return emit_event(sp, {
      npo_id: rec.npo_id,
      type: "recurring.charged",
      dedupe_key: `recurring.charged:${a.donation_id}`,
      data: {
        recurring: await body_of(sp, now),
        payment: { ...payment, status: "succeeded" },
      },
    });
  });
}

/**
 * a collection of a partner's recurring gift failed. the gift keeps its
 * state while the processor retries; `recurring.failed` is written once per
 * attempt. never throws, and any other subscription writes nothing
 */
export async function recurring_failed(
  tx: DbOrTx,
  a: Of &
    Pick<
      IPartnerFailedAttempt,
      "attempt_key" | "attempt_count" | "next_retry_at" | "failed_at"
    > & { reason: string }
): Promise<IMsg[]> {
  return guarded(tx, async (sp) => {
    const rec = await recurring_of(sp, a);
    if (!rec || rec.ended_at) return [];
    const [plan] = await sp
      .select({
        amount: partner_payments.amount,
        currency: partner_payments.currency,
      })
      .from(partner_payments)
      .where(
        and(
          eq(partner_payments.npo_id, rec.npo_id),
          eq(partner_payments.gift_id, rec.gift_id)
        )
      );
    if (!plan) return [];
    const failed_attempt: IPartnerFailedAttempt = {
      attempt_key: a.attempt_key,
      attempt_count: a.attempt_count,
      next_retry_at: a.next_retry_at,
      failed_at: a.failed_at,
      amount: plan.amount,
      currency: plan.currency,
    };
    const [now] = await sp
      .update(partner_recurring)
      .set({ failed_attempt })
      .where(eq(partner_recurring.id, rec.id))
      .returning();
    if (!now) return [];
    return emit_event(sp, {
      npo_id: rec.npo_id,
      type: "recurring.failed",
      dedupe_key: `recurring.failed:${a.attempt_key}:${a.attempt_count}`,
      data: { ...(await body_of(sp, now)), reason: a.reason },
    });
  });
}

/**
 * a partner's recurring gift ended at its processor: `lapsed` when its
 * collections failed past their retries, `ended` otherwise (a cancel, a
 * deletion). the first ending stands. never throws, and any other
 * subscription writes nothing
 */
export async function recurring_ended(
  tx: DbOrTx,
  a: Of & { lapsed: boolean; reason: string }
): Promise<IMsg[]> {
  return guarded(tx, async (sp) => {
    const rec = await recurring_of(sp, a);
    if (!rec) return [];
    return end(sp, rec, a.lapsed ? "lapsed" : "ended", a.reason);
  });
}

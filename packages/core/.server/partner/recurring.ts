import { and, eq, gt, isNull, type SQLWrapper, sql } from "drizzle-orm";
import { report_error } from "@/errors/report";
import { resp } from "@/helpers/https";
import type { IMsg } from "@/queue/types";
import type { Db } from "../pg/db";
import type { DbOrTx } from "../pg/queries/helpers";
import { sub_update } from "../pg/queries/subscription";
import { donation_settlements, donations } from "../pg/schema/donation";
import {
  type IPartnerFailedAttempt,
  type IPartnerPaymentAnswer,
  partner_events,
  partner_payments,
  partner_recurring,
} from "../pg/schema/partner";
import { subscriptions } from "../pg/schema/subscription";
import { unit_per_usd } from "../unit-per-usd";
import { emit_event, push_events, REBUILD_MS, restate_amount } from "./events";
import { to_minor } from "./money";
import { CHARGE, payment_of } from "./payment-read";
import { problem } from "./problem";
import { hold_stop, type IStop, try_stop } from "./recurring-stop";

/** `recurring.ended`'s `reason`: a closed set, so the donor's or an admin's
 * own words never reach the partner site. `processor_ended` is every ending
 * the processor reports with no reason of ours */
export type RecurringEndReason =
  | "partner_cancelled"
  | "donor_cancelled"
  | "payment_failed"
  | "processor_ended";

type Row = typeof partner_recurring.$inferSelect;

const iso = (t: string | Date | null) =>
  t === null ? null : new Date(t).toISOString();

/** the wire's *Recurring gift* */
async function body_of(tx: DbOrTx, rec: Row) {
  const [plan] = await tx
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
  return {
    id: rec.id,
    gift_id: rec.gift_id,
    customer_id: rec.customer_id,
    state: rec.state,
    interval: rec.interval,
    amount: plan?.amount,
    currency: plan?.currency,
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

/** holds the stop of what could still charge the donor, to be tried after
 * the commit and retried by the partner-events cron until the processor
 * confirms it: the subscription once one is recorded (its row turns inactive
 * here, as a donor's cancel does), else a paypal gift's subscription awaiting
 * approval, else a stripe gift's setup intent, so it can never make one.
 * written in the caller's transaction, so a gift whose ending rolls back
 * holds nothing */
async function stop_billing(
  tx: DbOrTx,
  rec: Row,
  client: IPartnerPaymentAnswer["client"] | undefined
): Promise<void> {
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
  const stop = ((): IStop | null => {
    if (sub) {
      return {
        kind:
          sub.platform === "paypal"
            ? "paypal_subscription"
            : "stripe_subscription",
        id: sub.id,
      };
    }
    if (client?.provider === "paypal") {
      return { kind: "paypal_subscription", id: client.token };
    }
    const seti = client && setup_intent_of(client.token);
    return seti ? { kind: "stripe_setup_intent", id: seti } : null;
  })();
  if (sub) {
    await sub_update(tx, sub.id, {
      status: "inactive",
      status_cancel_reason: "cancelled by the partner site",
    });
  }
  if (stop) await hold_stop(tx, rec.id, stop);
}

/** `POST /recurring/{id}/cancel`: ends the gift at once and answers when it
 * ended. the processor stop runs after the commit and never fails the
 * answer: one that failed is retried by the cron, and a repeat cancel sends
 * it again before answering the same `ended_at` */
export async function cancel_recurring(
  db: Db,
  npo_id: number,
  id: string
): Promise<Response> {
  const rec = await own(db, npo_id, id);
  if (!rec) return problem("not_found");
  const answer = (ended_at: string | Date) =>
    no_store({ id, ended_at: iso(ended_at) });
  if (rec.ended_at) {
    await try_stop(db, id);
    return answer(rec.ended_at);
  }

  const [plan] = await db
    .select({ response: partner_payments.response })
    .from(partner_payments)
    .where(
      and(
        eq(partner_payments.npo_id, npo_id),
        eq(partner_payments.gift_id, rec.gift_id)
      )
    );
  const { ended_at, msgs } = await db.transaction(async (tx) => {
    // the setup-intent webhook records the subscription under this lock: the
    // cancel waits for it and then stops the subscription it sees, or ends
    // first and the webhook stops what it just made
    await tx
      .select({ id: partner_recurring.id })
      .from(partner_recurring)
      .where(eq(partner_recurring.id, id))
      .for("update");
    await stop_billing(tx, rec, plan?.response?.client);
    const msgs = await end(tx, rec, "ended", "partner_cancelled");
    const [now] = await tx
      .select({ ended_at: partner_recurring.ended_at })
      .from(partner_recurring)
      .where(eq(partner_recurring.id, id));
    return { ended_at: now?.ended_at ?? new Date(), msgs };
  });
  await try_stop(db, id);
  await push_events(msgs);
  return answer(ended_at);
}

/** whether the tenant holds an event under `key`: a write that answered no
 * messages either repeated one or was lost */
async function on_record(tx: DbOrTx, npo_id: number, key: string) {
  const [seen] = await tx
    .select({ id: partner_events.id })
    .from(partner_events)
    .where(
      and(eq(partner_events.npo_id, npo_id), eq(partner_events.dedupe_key, key))
    );
  return !!seen;
}

/** ends the gift once: the first ending's time and reason stand, and its
 * event is written once. nothing will be charged after it, so it has no next
 * charge. an event write that is lost throws: nothing rebuilds it later */
async function end(
  tx: DbOrTx,
  rec: Row,
  state: "ended" | "lapsed",
  reason: RecurringEndReason
): Promise<IMsg[]> {
  const [ended] = await tx
    .update(partner_recurring)
    .set({
      state,
      ended_at: sql`now()`,
      end_reason: reason,
      next_charge_at: null,
    })
    .where(
      and(eq(partner_recurring.id, rec.id), isNull(partner_recurring.ended_at))
    )
    .returning();
  const now = ended ?? (await own(tx, rec.npo_id, rec.id));
  if (!now) return [];
  const key = `recurring.ended:${now.id}`;
  const msgs = await emit_event(tx, {
    npo_id: now.npo_id,
    type: "recurring.ended",
    dedupe_key: key,
    data: { ...(await body_of(tx, now)), reason: now.end_reason ?? reason },
  });
  if (msgs.length === 0 && !(await on_record(tx, now.npo_id, key))) {
    throw new Error(`recurring.ended for ${now.id} was not written`);
  }
  return msgs;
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

/** units per usd today, for a later collection of a partner's recurring gift:
 * each states its own rate. undefined for a gift in usd and for any other
 * order, whose collections keep the order's, and when there is no rate to read,
 * which must not hold back the settle */
export async function collection_upusd(
  tx: DbOrTx,
  order: { id: string; currency: string }
): Promise<number | undefined> {
  if (order.currency === "USD") return;
  if (!(await is_partner_recurring(tx, { order_id: order.id }))) return;
  try {
    return await unit_per_usd(order.currency, tx);
  } catch (err) {
    report_error(err, { where: "partner-collection-rate", id: order.id });
  }
}

/** the partner gift on `order_id` when the site had ended it by `at`; null
 * for a live gift or any other order */
export async function ended_by(
  tx: DbOrTx,
  order_id: string,
  at: string
): Promise<Row | null> {
  const rec = await recurring_of(tx, { order_id });
  if (!rec?.ended_at) return null;
  return new Date(rec.ended_at) <= new Date(at) ? rec : null;
}

/** call in the transaction that records the order's new subscription: locks
 * the order's partner gift, and when the site ended it meanwhile, marks the
 * subscription inactive and holds its stop, as a cancel does. answers the
 * gift whose stop to try after the commit (`try_stop`); null for a live gift
 * or any other order */
export async function stop_if_ended(
  tx: DbOrTx,
  order_id: string
): Promise<string | null> {
  const [rec] = await tx
    .select()
    .from(partner_recurring)
    .where(eq(partner_recurring.order_id, order_id))
    .for("update");
  if (!rec?.ended_at) return null;
  // the subscription is recorded on the order in this transaction, so it is
  // what is held, not the setup intent
  await stop_billing(tx, rec, undefined);
  return rec.id;
}

/** an ended gift whose processor bills again (a stripe setup intent that
 * succeeded after its cancel, a paypal subscription reactivated after its
 * gift ended) holds `stop` again. answers the gift whose stop to try after the
 * commit; null for a live gift or any other order */
export async function hold_stop_if_ended(
  tx: DbOrTx,
  of: Of,
  stop: IStop
): Promise<string | null> {
  const rec = await recurring_of(tx, of);
  if (!rec?.ended_at) return null;
  await hold_stop(tx, rec.id, stop);
  return rec.id;
}

/** whether a replay may still write the collection's `recurring.charged`:
 * its payment row is written no later than its settle's event, so while the
 * row is inside `REBUILD_MS` that event, if written, is still kept. past it the
 * event may be pruned, and writing it again would announce the collection
 * twice */
async function replayable(tx: DbOrTx, donation_id: string) {
  const [young] = await tx
    .select({ id: partner_payments.donation_id })
    .from(partner_payments)
    .where(
      and(
        eq(partner_payments.donation_id, donation_id),
        gt(
          partner_payments.created_at,
          sql`now() - make_interval(secs => ${REBUILD_MS / 1000})`
        )
      )
    );
  return !!young;
}

export interface ICharged {
  msgs: IMsg[];
  /** the event is on record nowhere: answer the delivery with an error once
   * the settle commits, so its redelivery replays the collection and writes
   * the event */
  lost: boolean;
}

/**
 * a collection of a partner's recurring gift settled as `donation_id` (the
 * order itself on the first, a donation of its own after): it becomes a
 * payment of the gift, which turns active, and `recurring.charged` is
 * written, once per collection. call it in the settle's transaction, which
 * the gift's change commits or fails with. a `replay` (a redelivery of a
 * collection already settled) changes nothing and only writes the event its
 * settle lost, a collection a refund reversed since included: it was
 * charged, and `payment_of` reads it as it settled. a replay past
 * `replayable` writes nothing. any other subscription writes nothing
 */
export async function recurring_charged(
  tx: DbOrTx,
  a: { order_id: string; donation_id: string; next_charge_at?: string | null },
  replay = false
): Promise<ICharged> {
  const none: ICharged = { msgs: [], lost: false };
  const rec = await recurring_of(tx, { order_id: a.order_id });
  if (!rec) return none;
  let now: Row | undefined = rec;
  if (!replay) {
    if (a.donation_id !== a.order_id) {
      const [plan] = await tx
        .select()
        .from(partner_payments)
        .where(
          and(
            eq(partner_payments.npo_id, rec.npo_id),
            eq(partner_payments.gift_id, rec.gift_id)
          )
        );
      if (!plan?.response) return none;
      // paypal can add a failed collection's amount to the next one, so the
      // payment states what its donation was charged, not the plan's amount
      const [paid] = await tx
        .select({
          base: donations.amount_base,
          tip: donations.amount_tip,
          fee_allowance: donations.amount_fee_allowance,
        })
        .from(donations)
        .where(eq(donations.id, a.donation_id));
      if (!paid) return none;
      const minor = (major: number) => to_minor(major, plan.currency);
      const amount = {
        // the donation holds both fee covers as one figure: split as the plan's
        ...restate_amount(
          { ...plan.amount, gift: 0, contribution: 0 },
          minor(paid.fee_allowance)
        ),
        gift: minor(paid.base),
        contribution: minor(paid.tip),
      };
      await tx
        .insert(partner_payments)
        .values({
          npo_id: rec.npo_id,
          gift_id: `${rec.gift_id}${CHARGE}${a.donation_id}`,
          fingerprint: plan.fingerprint,
          method: plan.method,
          currency: plan.currency,
          amount,
          attribution: plan.attribution,
          contribution_row: plan.contribution_row,
          // the link is the same page for every collection of the gift, so it
          // names this one by its payment id
          gift_url:
            plan.gift_url && `${plan.gift_url}?payment=${a.donation_id}`,
          donation_id: a.donation_id,
          recurring_id: rec.id,
          response: { id: a.donation_id, client: plan.response.client },
        })
        .onConflictDoNothing();
    }
    // an older collection settling late (its settle held for a balance
    // transaction, a redelivery) moves nothing back: it is the latest only
    // when the next charge it names is no earlier than the one held, or, when
    // either has none to compare (an ended gift holds none), when it settled
    // no earlier than the held payment did. a settlement's date is its
    // collection's own (stripe's invoice, paypal's sale), not when it arrived
    const settled_on = (id: SQLWrapper | string) =>
      sql`(select ${donation_settlements.date} from ${donation_settlements} where ${donation_settlements.donation_id} = ${id})`;
    const by_settlement = sql`(${partner_recurring.latest_payment_id} is null or ${settled_on(partner_recurring.latest_payment_id)} <= ${settled_on(a.donation_id)})`;
    const latest = a.next_charge_at
      ? sql`(case when ${partner_recurring.next_charge_at} is null then ${by_settlement} else ${partner_recurring.next_charge_at} <= ${a.next_charge_at}::timestamptz end)`
      : by_settlement;
    [now] = await tx
      .update(partner_recurring)
      .set({
        // an ended gift stays ended: a collection that was already under way
        // still reports
        state: sql`case when ${partner_recurring.ended_at} is null then 'active' else ${partner_recurring.state} end`,
        latest_payment_id: sql`case when ${latest} then ${a.donation_id} else ${partner_recurring.latest_payment_id} end`,
        failed_attempt: sql`case when ${latest} then null else ${partner_recurring.failed_attempt} end`,
        // an ended gift has no next charge
        ...(a.next_charge_at && {
          next_charge_at: sql`case when ${partner_recurring.ended_at} is null and ${latest} then ${a.next_charge_at}::timestamptz else ${partner_recurring.next_charge_at} end`,
        }),
      })
      .where(eq(partner_recurring.id, rec.id))
      .returning();
  }
  if (replay && !(await replayable(tx, a.donation_id))) return none;
  const payment = await payment_of(tx, rec.npo_id, a.donation_id);
  if (!now || !payment) return none;
  const key = `recurring.charged:${a.donation_id}`;
  const msgs = await emit_event(tx, {
    npo_id: rec.npo_id,
    type: "recurring.charged",
    dedupe_key: key,
    data: {
      recurring: await body_of(tx, now),
      payment: { ...payment, status: "succeeded" },
    },
  });
  if (msgs.length > 0) return { msgs, lost: false };
  // in a savepoint: a read that fails must not abort the settle around it
  const recorded = await tx
    .transaction((rd) => on_record(rd, rec.npo_id, key))
    .catch(() => false);
  return { msgs, lost: !recorded };
}

/**
 * the `recurring_charged` replay of a settled collection, found by its own
 * payment row, so it needs nothing from the processor. any other payment
 * writes nothing
 */
export async function replay_charged(
  tx: DbOrTx,
  donation_id: string
): Promise<ICharged> {
  const [hit] = await tx
    .select({ order_id: partner_recurring.order_id })
    .from(partner_payments)
    .innerJoin(
      partner_recurring,
      eq(partner_recurring.id, partner_payments.recurring_id)
    )
    .innerJoin(
      donation_settlements,
      eq(donation_settlements.donation_id, partner_payments.donation_id)
    )
    .where(eq(partner_payments.donation_id, donation_id));
  if (!hit) return { msgs: [], lost: false };
  return recurring_charged(tx, { order_id: hit.order_id, donation_id }, true);
}

/**
 * a reversal (a refund, a dispute) of a settled collection of a partner's
 * recurring gift, whose `recurring.charged` is on record nowhere, writes that
 * event first in the reversal's transaction, so the site hears of the charge
 * before what undid it. one it can't write throws, so the reversal's own event
 * is not written ahead of it. any other payment writes nothing
 */
export async function charged_before_reversal(
  tx: DbOrTx,
  donation_id: string
): Promise<IMsg[]> {
  const { msgs, lost } = await replay_charged(tx, donation_id);
  if (lost)
    throw new Error(`recurring.charged for ${donation_id} was not written`);
  return msgs;
}

/**
 * a collection of a partner's recurring gift failed. the gift keeps its
 * state while the processor retries; `recurring.failed` is written once per
 * `attempt_id`, which names this one attempt. the caller has checked the
 * collection is still unpaid. only the processor's word says it failed, so an
 * event write that is lost throws for the webhook's redelivery; any other
 * subscription writes nothing
 */
export async function recurring_failed(
  db: DbOrTx,
  a: Of &
    Pick<
      IPartnerFailedAttempt,
      "attempt_key" | "attempt_count" | "next_retry_at" | "failed_at"
    > & { attempt_id: string; reason: string }
): Promise<IMsg[]> {
  return db.transaction(async (sp) => {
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
    const key = `recurring.failed:${a.attempt_id}`;
    // a redelivered attempt changes nothing: a later one may be held since
    if (await on_record(sp, rec.npo_id, key)) return [];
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
    const msgs = await emit_event(sp, {
      npo_id: rec.npo_id,
      type: "recurring.failed",
      dedupe_key: key,
      data: { ...(await body_of(sp, now)), reason: a.reason },
    });
    if (msgs.length === 0 && !(await on_record(sp, rec.npo_id, key))) {
      throw new Error(`recurring.failed for ${rec.id} was not written`);
    }
    return msgs;
  });
}

/**
 * a partner's recurring gift ended at its processor: `lapsed` when its
 * collections failed past their retries, `ended` otherwise (a cancel, a
 * deletion). the first ending stands. `stop` is what still has to be stopped
 * at the processor (a suspended subscription it could resume), held for the
 * partner-events cron. an event write that is lost throws for the webhook's
 * redelivery; any other subscription writes nothing
 */
export async function recurring_ended(
  db: DbOrTx,
  a: Of & { lapsed: boolean; reason: RecurringEndReason; stop?: IStop }
): Promise<IMsg[]> {
  return db.transaction(async (sp) => {
    const rec = await recurring_of(sp, a);
    if (!rec) return [];
    if (a.stop) await hold_stop(sp, rec.id, a.stop);
    return end(sp, rec, a.lapsed ? "lapsed" : "ended", a.reason);
  });
}

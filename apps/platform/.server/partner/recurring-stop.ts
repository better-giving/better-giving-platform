import { PayPalApiError } from "@better-giving/paypal";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
} from "drizzle-orm";
import Stripe from "stripe";
import { report_error } from "#/errors/report";
import type { DbOrTx } from "../pg/queries/helpers";
import { type PartnerStopKind, partner_recurring } from "../pg/schema/partner";

type Row = typeof partner_recurring.$inferSelect;

export interface IStop {
  kind: PartnerStopKind;
  id: string;
}

/** failed attempts before staff are told; the retries go on after it */
export const STOP_ALERT_AFTER = 6;
/** stops the sweep tries per tick */
const STOP_BATCH = 25;
/** the sweep starts no stop past this, from its start: it runs first in the
 * partner-events cron, ahead of `sweep_events`' own budget, under the route's
 * `maxDuration` (api.cron.partner-events). a stop in flight finishes */
export const STOP_BUDGET_MS = 240_000;
/** the first retry's wait, doubling per failure up to `MAX_WAIT_S` */
const FIRST_WAIT_S = 5 * 60;
const MAX_WAIT_S = 6 * 60 * 60;
/** how long a sweep holds the stops it claimed, should it die mid-tick */
const CLAIM_S = 10 * 60;
const claim_until = sql`now() + make_interval(secs => ${CLAIM_S})`;

const CANCEL_COMMENT = "cancelled by the partner site";

/**
 * in the ending's transaction: `stop` is what is left to stop at the
 * processor. it comes due for the sweep only after `CLAIM_S`, as if claimed,
 * so the caller's `try_stop` after the commit is its one attempt until then.
 * a target already held and not yet confirmed keeps its attempts and alert;
 * any other replaces what was held, so the newest thing that can charge the
 * donor is the one retried
 */
export async function hold_stop(
  tx: DbOrTx,
  rec_id: string,
  stop: IStop
): Promise<void> {
  const same = sql`${partner_recurring.stop_kind} = ${stop.kind} and ${partner_recurring.stop_id} = ${stop.id} and ${partner_recurring.stop_confirmed_at} is null`;
  await tx
    .update(partner_recurring)
    .set({
      stop_kind: stop.kind,
      stop_id: stop.id,
      stop_next_at: claim_until,
      stop_confirmed_at: null,
      stop_attempts: sql`case when ${same} then ${partner_recurring.stop_attempts} else 0 end`,
      stop_last_error: sql`case when ${same} then ${partner_recurring.stop_last_error} else null end`,
      stop_alerted_at: sql`case when ${same} then ${partner_recurring.stop_alerted_at} else null end`,
    })
    .where(eq(partner_recurring.id, rec_id));
}

/** what an attempt learned: stopped, or not stoppable yet with nothing wrong
 * (a bank mandate still processing, an approval still pending) */
type Outcome = "confirmed" | "waiting";
/** how long a `waiting` stop sleeps before it is read again */
const WAITING_S = MAX_WAIT_S;

const STRIPE_ENDED = new Set<Stripe.Subscription.Status>([
  "canceled",
  "incomplete_expired",
]);

const stripe_missing = (err: unknown) =>
  err instanceof Stripe.errors.StripeError && err.code === "resource_missing";

async function stop_stripe_subscription(id: string): Promise<Outcome> {
  const { stripe } = await import("../kit/stripe");
  try {
    const live = await stripe.subscriptions.retrieve(id);
    if (STRIPE_ENDED.has(live.status)) return "confirmed";
    await stripe.subscriptions.cancel(id, {
      cancellation_details: { comment: CANCEL_COMMENT },
    });
    return "confirmed";
  } catch (err) {
    if (stripe_missing(err)) return "confirmed";
    throw err;
  }
}

/** a setup intent can only be cancelled before it is confirmed. a succeeded
 * one may already have made the order's subscription, recorded or not: every
 * live one of the customer's that bills this order is cancelled */
async function stop_setup_intent(id: string, rec: Row): Promise<Outcome> {
  const { stripe } = await import("../kit/stripe");
  try {
    await stripe.setupIntents.cancel(id);
    return "confirmed";
  } catch (err) {
    if (stripe_missing(err)) return "confirmed";
    if (
      !(err instanceof Stripe.errors.StripeError) ||
      err.code !== "setup_intent_unexpected_state"
    ) {
      throw err;
    }
  }
  const seti = await stripe.setupIntents.retrieve(id);
  if (seti.status === "canceled") return "confirmed";
  if (seti.status === "processing") return "waiting";
  if (seti.status !== "succeeded" || !seti.customer) {
    throw new Error(`setup intent ${id} is ${seti.status}`);
  }
  const customer =
    typeof seti.customer === "string" ? seti.customer : seti.customer.id;
  // every page: the order's subscription can sit past the first
  let starting_after: string | undefined;
  for (;;) {
    const page = await stripe.subscriptions.list({
      customer,
      status: "all",
      limit: 100,
      ...(starting_after && { starting_after }),
    });
    for (const sub of page.data) {
      if (sub.metadata?.order_id !== rec.order_id) continue;
      if (STRIPE_ENDED.has(sub.status)) continue;
      await stripe.subscriptions.cancel(sub.id, {
        cancellation_details: { comment: CANCEL_COMMENT },
      });
    }
    const last = page.data.at(-1);
    if (!page.has_more || !last) return "confirmed";
    starting_after = last.id;
  }
}

/** paypal cancels only an ACTIVE or SUSPENDED subscription: any other refusal
 * is read against its live status */
async function stop_paypal_subscription(id: string): Promise<Outcome> {
  const { paypal } = await import("../kit/paypal");
  try {
    await paypal.cancel_subscription(id, { reason: CANCEL_COMMENT });
    return "confirmed";
  } catch (err) {
    if (!(err instanceof PayPalApiError)) throw err;
    if (err.http_status === 404) return "confirmed";
    if (err.http_status !== 422) throw err;
  }
  const { status } = await paypal.get_subscription(id);
  if (status === "CANCELLED" || status === "EXPIRED") return "confirmed";
  // the donor can still approve it, and it bills nothing until they do
  if (status === "APPROVAL_PENDING" || status === "APPROVED") return "waiting";
  throw new Error(`paypal subscription ${id} is ${status} and refused cancel`);
}

const stop_at_processor = (kind: PartnerStopKind, id: string, rec: Row) => {
  switch (kind) {
    case "stripe_subscription":
      return stop_stripe_subscription(id);
    case "stripe_setup_intent":
      return stop_setup_intent(id, rec);
    case "paypal_subscription":
      return stop_paypal_subscription(id);
  }
};

const error_text = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).slice(0, 500);

/**
 * after the commit: tries the gift's held stop now, whether or not it is due,
 * and records what the processor said. never throws: its callers have
 * committed, and a stop it could not even read is the sweep's once the
 * held row comes due. answers whether the processor has confirmed the stop
 * (true too when none is held)
 */
export async function try_stop(db: DbOrTx, rec_id: string): Promise<boolean> {
  let rec: Row | undefined;
  try {
    [rec] = await db
      .select()
      .from(partner_recurring)
      .where(eq(partner_recurring.id, rec_id));
  } catch (err) {
    report_error(err, { where: "partner-recurring-stop", rec_id });
    return false;
  }
  if (!rec?.stop_kind || !rec.stop_id || rec.stop_confirmed_at) return true;
  const { stop_kind: kind, stop_id: id } = rec;
  // only while the held target is still this one: a newer one replaced it
  const held = and(
    eq(partner_recurring.id, rec_id),
    eq(partner_recurring.stop_kind, kind),
    eq(partner_recurring.stop_id, id),
    isNull(partner_recurring.stop_confirmed_at)
  );
  let outcome: Outcome;
  try {
    outcome = await stop_at_processor(kind, id, rec);
  } catch (err) {
    report_error(err, { where: "partner-recurring-stop", rec_id, kind, id });
    try {
      await failed(db, rec, held, err);
    } catch (write_err) {
      report_error(write_err, { where: "partner-recurring-stop", rec_id });
    }
    return false;
  }
  try {
    await db
      .update(partner_recurring)
      .set(
        outcome === "confirmed"
          ? {
              stop_confirmed_at: sql`now()`,
              stop_next_at: null,
              stop_last_error: null,
            }
          : {
              stop_next_at: sql`now() + make_interval(secs => ${WAITING_S})`,
            }
      )
      .where(held);
  } catch (err) {
    // the processor stopped it; the next try reads that again
    report_error(err, { where: "partner-recurring-stop", rec_id });
  }
  return outcome === "confirmed";
}

async function failed(
  db: DbOrTx,
  rec: Row,
  held: ReturnType<typeof and>,
  err: unknown
) {
  // the count, and the wait from it, are the row's, not `rec`'s: another
  // worker may have failed since. a set expression reads the row before this
  // update, so the new count n waits `FIRST_WAIT_S * 2^(n-1)`
  const [counted] = await db
    .update(partner_recurring)
    .set({
      stop_attempts: sql`${partner_recurring.stop_attempts} + 1`,
      stop_last_error: error_text(err),
      stop_next_at: sql`now() + make_interval(secs => least(${FIRST_WAIT_S} * power(2, ${partner_recurring.stop_attempts}), ${MAX_WAIT_S}))`,
    })
    .where(held)
    .returning({ attempts: partner_recurring.stop_attempts });
  if (!counted || counted.attempts < STOP_ALERT_AFTER) return;
  const { attempts } = counted;
  // claimed first, so two workers failing together alert once
  const [claimed] = await db
    .update(partner_recurring)
    .set({ stop_alerted_at: sql`now()` })
    .where(and(held, isNull(partner_recurring.stop_alerted_at)))
    .returning({ id: partner_recurring.id });
  if (!claimed) return;
  try {
    const { fiat_monitor } = await import("../kit/slack");
    await fiat_monitor.send_alert({
      type: "ERROR",
      from: "partner-recurring-stop",
      title: `Stopping a partner site's ended recurring gift keeps failing`,
      body: [
        `gift ${rec.id} (order ${rec.order_id}): ${rec.stop_kind} ${rec.stop_id} has failed ${attempts} times, last with: ${error_text(err)}`,
        `the partner site was told the gift ended, and the donor may still be charged. it is retried every few hours; cancel ${rec.stop_id} in the dashboard to end it now.`,
      ].join("\n"),
    });
  } catch (alert_err) {
    // unclaimed again, so the next failure alerts
    report_error(alert_err, {
      where: "partner-recurring-stop",
      rec_id: rec.id,
    });
    await db
      .update(partner_recurring)
      .set({ stop_alerted_at: null })
      .where(held);
  }
}

/** the oldest due stop, claimed for `CLAIM_S` so an overlapping tick leaves
 * it alone; null when none is due */
async function claim_next(db: DbOrTx): Promise<string | null> {
  const due = db
    .select({ id: partner_recurring.id })
    .from(partner_recurring)
    .where(
      and(
        isNotNull(partner_recurring.stop_id),
        isNull(partner_recurring.stop_confirmed_at),
        lte(partner_recurring.stop_next_at, sql`now()`)
      )
    )
    .orderBy(asc(partner_recurring.stop_next_at))
    .limit(1)
    .for("update", { skipLocked: true });
  const [claimed] = await db
    .update(partner_recurring)
    .set({ stop_next_at: claim_until })
    .where(inArray(partner_recurring.id, due))
    .returning({ id: partner_recurring.id });
  return claimed?.id ?? null;
}

/**
 * the partner-events cron's step: held stops that are due and not yet
 * confirmed are tried again, oldest due first, at most `STOP_BATCH` per tick.
 * none starts once `STOP_BUDGET_MS` is spent, so the tick's event delivery
 * keeps its time; what is left stays due for the next tick. never throws;
 * answers how many were confirmed
 */
export async function retry_stops(
  db: DbOrTx,
  opts: { now?: () => number } = {}
): Promise<number> {
  const clock = opts.now ?? Date.now;
  const stop_at = clock() + STOP_BUDGET_MS;
  let confirmed = 0;
  for (let i = 0; i < STOP_BATCH && clock() < stop_at; i++) {
    let id: string | null;
    try {
      id = await claim_next(db);
    } catch (err) {
      report_error(err, { where: "partner-recurring-stop-sweep" });
      break;
    }
    if (!id) break;
    if (await try_stop(db, id)) confirmed++;
  }
  return confirmed;
}

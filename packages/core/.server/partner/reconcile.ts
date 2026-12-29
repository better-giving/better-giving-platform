import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { report_error } from "@/errors/report";
import { DELIVERED_STATES } from "@/payouts/wise-path";
import type { IMsg } from "@/queue/types";
import { SENDING_WINDOW_MS } from "@/stripe-connect/sent";
import { donation_lock } from "../pg/queries/donation";
import type { DbOrTx } from "../pg/queries/helpers";
import { settlement_locked } from "../pg/queries/payout";
import { donation_disputes } from "../pg/schema/dispute";
import { dists } from "../pg/schema/dist";
import { donations } from "../pg/schema/donation";
import {
  partner_events,
  partner_payments,
  partner_tenants,
} from "../pg/schema/partner";
import { payouts, settlements } from "../pg/schema/payout";
import { donation_takes } from "../pg/schema/take";
import {
  emit_dispute_close,
  emit_refund_failed,
} from "../refund/partner-events";
import { emit_event, push_events, REBUILD_MS, revised_part } from "./events";
import {
  emit_payment_event,
  emit_payment_updated,
  emit_payout_returned,
  emit_payout_settled,
  emit_reversal_event,
} from "./payment-events";
import { ever_settled, is_paid, refunded_unsettled } from "./payment-read";

/** rows of each kind read per run */
export const BATCH = 100;
export const WINDOW = sql`now() - make_interval(secs => ${REBUILD_MS / 1000})`;
const SENDING_CUTOFF = sql`now() - make_interval(secs => ${SENDING_WINDOW_MS / 1000})`;

const event_with = (npo_id: unknown, key: unknown) =>
  sql`exists (select 1 from ${partner_events} where ${partner_events.npo_id} = ${npo_id} and ${partner_events.dedupe_key} = ${key})`;
/** no event of this tenant has the dedupe key `key` (an sql expression) */
export const no_event = (npo_id: unknown, key: unknown) =>
  sql`not ${event_with(npo_id, key)}`;

/**
 * each rebuild reads its candidates, then writes every one in a transaction of
 * its own that takes the gift's locks first and reads the row again, so a
 * change that commits between the two (a refund failing, a dispute closing, a
 * payment settling) is seen and the event follows it. the locks are the ones
 * the refund handlers take, in their order: the donation, then its dists. the
 * dists are locked here, not through the refund core's helper, which that core
 * keeps behind itself. one row that fails is reported and the rest still run
 */
async function per_gift<T extends { donation_id: string }>(
  db: DbOrTx,
  rows: T[],
  write: (tx: DbOrTx, row: T) => Promise<IMsg[]>
): Promise<IMsg[]> {
  const msgs: IMsg[] = [];
  for (const row of rows) {
    try {
      msgs.push(
        ...(await db.transaction(async (tx) => {
          await donation_lock(tx, row.donation_id);
          // every dist of the gift, in id order as the refund core takes them,
          // so a refund recorded under only the dists' locks waits too
          await tx
            .select({ id: dists.id })
            .from(dists)
            .where(eq(dists.donation_id, row.donation_id))
            .orderBy(asc(dists.id))
            .for("update");
          return write(tx, row);
        }))
      );
    } catch (err) {
      report_error(err, {
        where: "partner-reconcile",
        donation_id: row.donation_id,
      });
    }
  }
  return msgs;
}

const payment_rows = (db: DbOrTx, only?: string) =>
  db
    .select({
      donation_id: partner_payments.donation_id,
      status: donations.status,
      method: partner_payments.method,
      superseded_at: partner_payments.superseded_at,
      settled: ever_settled,
    })
    .from(partner_payments)
    .innerJoin(donations, eq(donations.id, partner_payments.donation_id))
    .where(
      and(
        only ? eq(partner_payments.donation_id, only) : undefined,
        gt(partner_payments.created_at, WINDOW),
        // a recurring collection has no payment.settled
        eq(donations.frequency, "one-time"),
        inArray(donations.status, [
          "settled",
          "refunded",
          "refunded_loss",
          "failed",
          "expired",
          "cancelled",
        ]),
        no_event(
          partner_payments.npo_id,
          // a refund is told settled only where the money settled first
          sql`(case when ${donations.status} = 'settled' or (${donations.status} in ('refunded','refunded_loss') and ${ever_settled}) then 'payment.settled:' when ${donations.status} in ('failed','refunded','refunded_loss') then 'payment.failed:' else 'payment.expired:' end) || ${partner_payments.donation_id}`
        )
      )
    )
    .orderBy(asc(partner_payments.created_at))
    .limit(only ? 1 : BATCH);

async function payments(db: DbOrTx): Promise<IMsg[]> {
  const rows = (await payment_rows(db)).flatMap((r) =>
    r.donation_id ? [{ ...r, donation_id: r.donation_id }] : []
  );
  return per_gift(db, rows, async (tx, r) => {
    // read again under the locks: the status may have moved since
    const [now] = await payment_rows(tx, r.donation_id);
    if (!now?.donation_id) return [];
    const settled = is_paid(now.status, now.settled);
    const failed =
      now.status === "failed" || refunded_unsettled(now.status, now.settled);
    return emit_payment_event(tx, {
      donation_id: now.donation_id,
      type: settled
        ? "payment.settled"
        : failed
          ? "payment.failed"
          : "payment.expired",
      ...(settled ? {} : { reason: closed_reason(now) }),
    });
  });
}

/** the reason the live write gives for this close, so a rebuilt event says
 * what happened: `recovered` only where the row doesn't tell */
const closed_reason = (r: {
  status: string;
  method: string;
  superseded_at: unknown;
  settled: boolean;
}): string => {
  // only chariot's grant cancel leaves a gift cancelled
  if (r.status === "cancelled") return "grant_canceled";
  if (refunded_unsettled(r.status, r.settled)) return "refunded_before_settle";
  if (r.status === "failed") {
    return r.method === "crypto" ? "payment_failed" : "recovered";
  }
  if (r.status !== "expired") return "recovered";
  // a paypal order voided unapproved is closed under a renamed gift id
  if (r.superseded_at) return "order_voided";
  // the sweep's lapse and nowpayments' own `expired` alike: nothing arrived
  if (r.method === "crypto") return "deposit_expired";
  return "recovered";
};

/** crypto deposits nothing arrived on by the time they were watched until.
 * one confirming has a deposit on its way and is left to its ipn */
const lapsed_rows = (db: DbOrTx, only?: string) =>
  db
    .select({ donation_id: partner_payments.donation_id })
    .from(partner_payments)
    .innerJoin(donations, eq(donations.id, partner_payments.donation_id))
    .where(
      and(
        only ? eq(partner_payments.donation_id, only) : undefined,
        eq(partner_payments.method, "crypto"),
        inArray(donations.status, ["created", "intent"]),
        sql`(${partner_payments.response}->'deposit'->>'valid_until')::timestamptz < now()`
      )
    )
    .orderBy(asc(partner_payments.created_at))
    .limit(only ? 1 : BATCH);

/** kept deposits whose request died before answering, now no longer watched:
 * nobody was given the address, so nothing can arrive on it */
const unanswered_rows = (db: DbOrTx, only?: string) =>
  db
    .select({ donation_id: partner_payments.donation_id })
    .from(partner_payments)
    .innerJoin(donations, eq(donations.id, partner_payments.donation_id))
    .where(
      and(
        only ? eq(partner_payments.donation_id, only) : undefined,
        eq(partner_payments.method, "crypto"),
        isNull(partner_payments.response),
        inArray(donations.status, ["created", "intent"]),
        sql`(${partner_payments.provider_state}->'deposit'->>'valid_until')::timestamptz < now()`
      )
    )
    .orderBy(asc(partner_payments.created_at))
    .limit(only ? 1 : BATCH);

/** a crypto payment's expiry: no ipn reports one nobody paid, so the sweep
 * closes it once its deposit is no longer watched. one never answered gives
 * its gift id back, as a refusal would, and tells the site nothing: it never
 * had the id */
async function lapsed_deposits(db: DbOrTx): Promise<IMsg[]> {
  const unanswered = (await unanswered_rows(db)).flatMap((r) =>
    r.donation_id ? [{ donation_id: r.donation_id }] : []
  );
  await per_gift(db, unanswered, async (tx, r) => {
    const [now] = await unanswered_rows(tx, r.donation_id);
    if (!now) return [];
    await tx
      .delete(partner_payments)
      .where(
        and(
          eq(partner_payments.donation_id, r.donation_id),
          isNull(partner_payments.response)
        )
      );
    await tx
      .update(donations)
      .set({ status: "expired" })
      .where(eq(donations.id, r.donation_id));
    return [];
  });

  const rows = (await lapsed_rows(db)).flatMap((r) =>
    r.donation_id ? [{ donation_id: r.donation_id }] : []
  );
  return per_gift(db, rows, async (tx, r) => {
    const [now] = await lapsed_rows(tx, r.donation_id);
    if (!now) return [];
    await tx
      .update(donations)
      .set({ status: "expired" })
      .where(eq(donations.id, r.donation_id));
    return emit_payment_event(tx, {
      donation_id: r.donation_id,
      type: "payment.expired",
      reason: "deposit_expired",
    });
  });
}

const refund_rows = (db: DbOrTx, only?: { donation_id: string; ref: string }) =>
  db
    .select({
      donation_id: donation_takes.donation_id,
      ref: donation_takes.ref,
      share: donation_takes.share,
      status: donation_takes.status,
      refunded_at: donation_takes.refunded_at,
    })
    .from(donation_takes)
    .innerJoin(
      partner_payments,
      eq(partner_payments.donation_id, donation_takes.donation_id)
    )
    .where(
      and(
        only
          ? and(
              eq(donation_takes.donation_id, only.donation_id),
              eq(donation_takes.ref, only.ref)
            )
          : undefined,
        eq(donation_takes.kind, "refund"),
        gt(donation_takes.created_at, WINDOW),
        // a failure that came before its refund was told nothing live
        sql`(${donation_takes.status} = 'active' or ${event_with(
          partner_payments.npo_id,
          sql`'payment.refunded:' || ${donation_takes.ref}`
        )})`,
        no_event(
          partner_payments.npo_id,
          sql`(case when ${donation_takes.status} = 'active' then 'payment.refunded:' else 'payment.refund_failed:' end) || ${donation_takes.ref}`
        )
      )
    )
    .orderBy(asc(donation_takes.created_at))
    .limit(only ? 1 : BATCH);

async function refunds(db: DbOrTx): Promise<IMsg[]> {
  const rows = await refund_rows(db);
  return per_gift(db, rows, async (tx, r) => {
    // the take's status is read again under the gift's locks, where a
    // `refund_failed` that committed since is seen: it is told as failed, not
    // as a refund the failure has already undone
    const [now] = await refund_rows(tx, r);
    if (!now) return [];
    if (now.status !== "active") return emit_refund_failed(tx, now);
    return emit_reversal_event(tx, {
      donation_id: now.donation_id,
      type: "payment.refunded",
      kind: "refund",
      ref: now.ref,
      share: now.share,
      ...(now.refunded_at ? { occurred_at: now.refunded_at } : {}),
    });
  });
}

const dispute_base = {
  id: donation_disputes.id,
  donation_id: donation_disputes.donation_id,
  status: donation_disputes.status,
  share: donation_disputes.share,
  opened_at: donation_disputes.opened_at,
  closed_at: donation_disputes.closed_at,
};

const opened_rows = (db: DbOrTx, only?: string) =>
  db
    .select(dispute_base)
    .from(donation_disputes)
    .innerJoin(
      partner_payments,
      eq(partner_payments.donation_id, donation_disputes.donation_id)
    )
    .where(
      and(
        only ? eq(donation_disputes.id, only) : undefined,
        isNotNull(donation_disputes.share),
        gt(donation_disputes.opened_at, WINDOW),
        // an opening written after its close would read as a dispute opened
        // again, so one whose close is on record is left untold
        sql`not exists (select 1 from ${partner_events} where ${partner_events.npo_id} = ${partner_payments.npo_id} and ${partner_events.dedupe_key} like 'payment.dispute_closed:' || ${donation_disputes.id} || ':%')`,
        no_event(
          partner_payments.npo_id,
          sql`'payment.disputed:' || ${donation_disputes.id}`
        )
      )
    )
    .orderBy(asc(donation_disputes.opened_at))
    .limit(only ? 1 : BATCH);

const own = alias(donation_takes, "own");

/** how the site is told a dispute closed: as its record says, but one lost
 * whose take a refund undid was paid by that refund, whose own event carries
 * the money, so it closes `accepted` with nothing moved */
const told_status = sql<string>`case when ${donation_disputes.status} = 'lost' and ${own.chargeback_ref} is null and ${own.status} = 'undone' then 'accepted' else ${donation_disputes.status} end`;

// a close is told only for a dispute the site was told opened, and a loss
// only once its chargeback is on record: the close is written before the
// reversal, which writes the loss's event sized by the chargeback's take.
// a dispute paid by a refund is recorded lost too, with no chargeback to
// come: `told_status` tells it
const closed_rows = (db: DbOrTx, only?: string) =>
  db
    .select({
      ...dispute_base,
      status: told_status,
      share:
        sql<number>`case when ${donation_disputes.status} = 'lost' then ${own.share} else ${donation_disputes.share} end`.mapWith(
          Number
        ),
    })
    .from(donation_disputes)
    .innerJoin(
      partner_payments,
      eq(partner_payments.donation_id, donation_disputes.donation_id)
    )
    .leftJoin(
      own,
      and(
        eq(own.donation_id, donation_disputes.donation_id),
        eq(own.ref, donation_disputes.id),
        eq(own.kind, "dispute")
      )
    )
    .where(
      and(
        only ? eq(donation_disputes.id, only) : undefined,
        sql`${donation_disputes.status} <> 'open'`,
        gt(donation_disputes.closed_at, WINDOW),
        event_with(
          partner_payments.npo_id,
          sql`'payment.disputed:' || ${donation_disputes.id}`
        ),
        sql`(${told_status} <> 'lost' or ${own.chargeback_ref} is not null)`,
        no_event(
          partner_payments.npo_id,
          sql`'payment.dispute_closed:' || ${donation_disputes.id} || ':' || ${told_status}`
        )
      )
    )
    .orderBy(asc(donation_disputes.closed_at))
    .limit(only ? 1 : BATCH);

async function disputes(db: DbOrTx): Promise<IMsg[]> {
  const opened = await per_gift(db, await opened_rows(db), async (tx, d0) => {
    const [d] = await opened_rows(tx, d0.id);
    if (!d) return [];
    return emit_reversal_event(tx, {
      donation_id: d.donation_id,
      type: "payment.disputed",
      kind: "dispute_opened",
      ref: d.id,
      share: d.share ?? 1,
      occurred_at: d.opened_at,
    });
  });
  // read after the openings are written, so a dispute opened and closed
  // while the sweep was down is told in that order
  const closed = await per_gift(db, await closed_rows(db), async (tx, d0) => {
    const [d] = await closed_rows(tx, d0.id);
    return d ? emit_dispute_close(tx, d) : [];
  });
  return [...opened, ...closed];
}

/** `payouts` is a payout's state, and moves: a re-send clears `settled_id` and
 * `settled_date` and puts a returned payout back to pending. a rebuild reads
 * the settlement (its amount, its sources and its wise state stay) and trusts a
 * payout row only while it still names the settlement. a figure it can't
 * derive from those is not written: it is reported, for ops */
async function payout_events(db: DbOrTx): Promise<IMsg[]> {
  const msgs: IMsg[] = [];
  const lock = async (tx: DbOrTx, npo_id: number, id: string) => {
    // the order `return_settlement` and `record_state` take
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`grant_run:npo:${npo_id}`}, 0))`
    );
    return settlement_locked(tx, id);
  };
  const base = (extra: SQL | undefined) =>
    and(gt(settlements.date, WINDOW), isNotNull(settlements.npo_id), extra);

  const unsettled = (only?: string) =>
    and(
      only ? eq(settlements.id, only) : undefined,
      // a run the gift's debt netted to nothing moved no money, and is told nothing
      gt(settlements.amount, 0),
      // a delivered or wire-paid run settled. a returned one did only if a
      // payout still carries the day it settled: one that went back before
      // Wise reported it sent never did, and one whose payouts were all
      // re-sent can't be told apart from it, so neither is a candidate
      or(
        inArray(settlements.status, [...DELIVERED_STATES]),
        and(
          eq(settlements.status, "returned"),
          sql`exists (select 1 from ${payouts} where ${payouts.settled_id} = ${settlements.id} and ${payouts.settled_date} is not null)`
        )
      ),
      sql`exists (select 1 from partner_tenants where partner_tenants.npo_id = ${settlements.npo_id})`,
      no_event(settlements.npo_id, sql`'payout.settled:' || ${settlements.id}`)
    );
  const settled = await db
    .select({ id: settlements.id, npo_id: settlements.npo_id })
    .from(settlements)
    .where(base(unsettled()))
    .orderBy(asc(settlements.date))
    .limit(BATCH);
  for (const c of settled) {
    try {
      msgs.push(
        ...(await db.transaction(async (tx) => {
          const s = await lock(tx, c.npo_id as number, c.id);
          if (!s || s.npo_id === null) return [];
          const [still] = await tx
            .select({ id: settlements.id })
            .from(settlements)
            .where(and(base(unsettled(c.id))));
          if (!still) return [];
          // when the grant settled: the earliest day a payout of it was
          // stamped, kept while any payout still names the settlement. one
          // whose payouts were all re-sent has lost it, and is not guessed
          const [at] = await tx
            .select({
              at: sql<string>`min(${payouts.settled_date})`.mapWith(
                payouts.settled_date
              ),
            })
            .from(payouts)
            .where(eq(payouts.settled_id, s.id));
          if (!at?.at) {
            report_error(
              new Error(
                "payout.settled can't be rebuilt: no payout of the run still carries the day it settled"
              ),
              {
                where: "partner-reconcile",
                settlement_id: s.id,
                npo_id: s.npo_id,
              }
            );
            return [];
          }
          return emit_payout_settled(tx, {
            npo_id: s.npo_id,
            payout_id: s.id,
            amount_usd: s.amount,
            settled_at: at.at,
            sources: s.sources ?? [],
          });
        }))
      );
    } catch (err) {
      report_error(err, { where: "partner-reconcile", settlement_id: c.id });
    }
  }

  // a return is told only for a grant the site was told settled
  const unreturned = (only?: string) =>
    and(
      only ? eq(settlements.id, only) : undefined,
      eq(settlements.status, "returned"),
      event_with(
        settlements.npo_id,
        sql`'payout.settled:' || ${settlements.id}`
      ),
      no_event(
        settlements.npo_id,
        sql`'payout.returned:ret_' || ${settlements.id}`
      ),
      // a run whose share can't be derived (its payouts were re-sent) is no
      // candidate: it would fill the oldest-first batch every run and keep
      // newer, rebuildable returns out of it until it left the window
      sql`exists (select 1 from ${payouts} where ${payouts.settled_id} = ${settlements.id} and ${payouts.type} in ('returned', 'refunded_loss', 'refunded'))`
    );
  const returned = await db
    .select({ id: settlements.id, npo_id: settlements.npo_id })
    .from(settlements)
    .where(base(unreturned()))
    .orderBy(asc(settlements.date))
    .limit(BATCH);
  for (const c of returned) {
    try {
      msgs.push(
        ...(await db.transaction(async (tx) => {
          const s = await lock(tx, c.npo_id as number, c.id);
          if (!s || s.npo_id === null) return [];
          const [still] = await tx
            .select({ id: settlements.id })
            .from(settlements)
            .where(base(unreturned(c.id)));
          if (!still) return [];
          // the share of the run that came back, as the return itself sized
          // it: from the payouts still naming the settlement. a re-send has
          // since put them back to pending and cleared the name, and then
          // the share is unknown, not zero and not the whole grant
          const run = await tx
            .select({ type: payouts.type, amount: payouts.amount })
            .from(payouts)
            .where(eq(payouts.settled_id, s.id));
          const whole = run.reduce((n, p) => n + p.amount, 0);
          const back = run
            // taken back by the return: returned, a loss refund in flight,
            // and a loss since reversed (`refunded`, which keeps the name)
            .filter((p) =>
              ["returned", "refunded_loss", "refunded"].includes(p.type)
            )
            .reduce((n, p) => n + p.amount, 0);
          if (whole <= 0 || back <= 0) {
            report_error(
              new Error(
                "payout.returned can't be rebuilt: no payout of the run still names the settlement, so how much came back is unknown"
              ),
              {
                where: "partner-reconcile",
                settlement_id: s.id,
                npo_id: s.npo_id,
              }
            );
            return [];
          }
          return emit_payout_returned(tx, {
            npo_id: s.npo_id,
            payout_id: s.id,
            return_id: `ret_${s.id}`,
            amount_usd: (s.amount * back) / whole,
            // the return's own time isn't kept: this is when it was recovered
            returned_at: new Date().toISOString(),
          });
        }))
      );
    } catch (err) {
      report_error(err, { where: "partner-reconcile", settlement_id: c.id });
    }
  }
  return msgs;
}

/** settled shares routed to a nonprofit's Stripe account with no transfer past
 * `SENDING_WINDOW_MS` and no `not_sent` event yet (including a `distributed`
 * event that already reported `not_sent`, as for a bank payment settling past
 * it), within `REBUILD_MS` so event pruning cannot re-fire old rows. requires
 * a tenant row so an orphan payment never stalls `BATCH` */
const unsent_share_rows = (db: DbOrTx, only?: string) =>
  db
    .select({
      donation_id: dists.donation_id,
      npo_id: partner_payments.npo_id,
    })
    .from(dists)
    .innerJoin(
      partner_payments,
      and(
        eq(partner_payments.donation_id, dists.donation_id),
        eq(partner_payments.npo_id, dists.to_id)
      )
    )
    .innerJoin(
      partner_tenants,
      eq(partner_tenants.npo_id, partner_payments.npo_id)
    )
    .where(
      and(
        only ? eq(dists.donation_id, only) : undefined,
        isNotNull(dists.stripe_routed_to),
        isNull(dists.stripe_transfer_id),
        eq(dists.status, "settled"),
        gt(dists.date_created, WINDOW),
        lt(dists.date_created, SENDING_CUTOFF),
        no_event(
          partner_payments.npo_id,
          sql`'payment.updated:not_sent:' || ${dists.donation_id}`
        ),
        sql`not exists (select 1 from ${partner_events} where ${partner_events.npo_id} = ${partner_payments.npo_id} and ${partner_events.dedupe_key} = 'payment.updated:distributed:' || ${dists.donation_id} and ${partner_events.data}->>'stripe_payout' = 'not_sent')`
      )
    )
    .orderBy(asc(dists.date_created))
    .limit(only ? 1 : BATCH);

async function unsent_shares(db: DbOrTx): Promise<IMsg[]> {
  const rows = await unsent_share_rows(db);
  return per_gift(db, rows, async (tx, r) => {
    const [now] = await unsent_share_rows(tx, r.donation_id);
    if (!now) return [];
    return emit_payment_updated(tx, {
      donation_id: now.donation_id,
      npo_id: now.npo_id,
      change: "not_sent",
    });
  });
}

/**
 * writes the events a failed write lost, from the money state that committed
 * without them, and runs the two time-based transitions that have no webhook:
 * crypto deposits past `valid_until` expiring (`lapsed_deposits`) and settled
 * routed shares past `SENDING_WINDOW_MS` with no transfer turning `not_sent`
 * (`unsent_shares`). nothing redelivers a settle, a refund, a dispute or a
 * payout once its transaction has committed, so the cron's pass rebuilds each
 * missing event under the same dedupe key the original write used: a run that
 * finds the event already there writes nothing, and one that finds it missing
 * writes it late, so it takes a later `seq` than events that followed it
 * (sites don't assume order). a row is read for `REBUILD_MS` after its own
 * time (the payment's, the refund's, the dispute's open or close, the
 * settlement's, the routed share's), and at most `BATCH` rows of each kind per
 * run, oldest first. only what the live path writes is rebuilt: a change it
 * reports to no site stays unreported, except a dispute lost but paid by a
 * refund (`told_status`) and the two transition sweeps above.
 *
 * reads each step's source, one kind at a time: a kind that fails is reported
 * and the rest still run. returns how many events it wrote
 */
export async function reconcile_events(db: DbOrTx): Promise<number> {
  const msgs: IMsg[] = [];
  // the expiry first, so the lost-event rebuild never tells it as `recovered`
  for (const step of [
    lapsed_deposits,
    payments,
    refunds,
    disputes,
    payout_events,
    unsent_shares,
  ]) {
    try {
      msgs.push(...(await step(db)));
    } catch (err) {
      report_error(err, { where: "partner-reconcile", step: step.name });
    }
  }
  await push_events(msgs);
  return msgs.length;
}

/** the tenant's current readiness revision has an event; writes it when a
 * failed write lost it. an older revision's is not worth sending: the site
 * ignores an older revision than the one it holds */
export async function availability_recover(
  db: DbOrTx,
  npo_id: number,
  body: { revision: number } & Record<string, unknown>
): Promise<IMsg[]> {
  const key = `availability:${body.revision}`;
  const [seen] = await db
    .select({ id: partner_events.id })
    .from(partner_events)
    .where(
      and(eq(partner_events.npo_id, npo_id), eq(partner_events.dedupe_key, key))
    );
  if (seen) return [];
  return emit_event(db, {
    npo_id,
    type: "availability.changed",
    dedupe_key: key,
    data: revised_part(body),
  });
}

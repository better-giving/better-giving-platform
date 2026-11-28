import { and, asc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { report_error } from "#/errors/report";
import type { IMsg } from "@/queue/types";
import type { DbOrTx } from "../pg/queries/helpers";
import { donation_disputes } from "../pg/schema/dispute";
import { donations } from "../pg/schema/donation";
import {
  partner_events,
  partner_payments,
  partner_tenants,
} from "../pg/schema/partner";
import { payouts, settlements } from "../pg/schema/payout";
import { donation_takes } from "../pg/schema/take";
import { emit_dispute_close, emit_share_event } from "../refund/partner-events";
import { emit_event, push_events, RETAIN_MS } from "./events";
import {
  emit_payment_event,
  emit_payout_returned,
  emit_payout_settled,
} from "./payment-events";

/** rows of each kind read per run */
const BATCH = 100;
/** under RETAIN_MS: an event written with its row is still kept when the
 * sweep reads the row, so a deleted one is never written, and sent, again */
const WINDOW_MS = RETAIN_MS - 30 * 24 * 60 * 60 * 1000;
const WINDOW = sql`now() - make_interval(secs => ${WINDOW_MS / 1000})`;

const event_with = (npo_id: unknown, key: unknown) =>
  sql`exists (select 1 from ${partner_events} where ${partner_events.npo_id} = ${npo_id} and ${partner_events.dedupe_key} = ${key})`;
/** no event of this tenant has the dedupe key `key` (an sql expression) */
const no_event = (npo_id: unknown, key: unknown) =>
  sql`not ${event_with(npo_id, key)}`;

async function payments(db: DbOrTx): Promise<IMsg[]> {
  const rows = await db
    .select({ id: partner_payments.donation_id, status: donations.status })
    .from(partner_payments)
    .innerJoin(donations, eq(donations.id, partner_payments.donation_id))
    .where(
      and(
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
          sql`(case when ${donations.status} in ('settled','refunded','refunded_loss') then 'payment.settled:' when ${donations.status} = 'failed' then 'payment.failed:' else 'payment.expired:' end) || ${partner_payments.donation_id}`
        )
      )
    )
    .orderBy(asc(partner_payments.created_at))
    .limit(BATCH);
  const msgs: IMsg[] = [];
  for (const r of rows) {
    if (!r.id) continue;
    const settled = ["settled", "refunded", "refunded_loss"].includes(r.status);
    msgs.push(
      ...(await emit_payment_event(db, {
        donation_id: r.id,
        type: settled
          ? "payment.settled"
          : r.status === "failed"
            ? "payment.failed"
            : "payment.expired",
        // only chariot's grant cancel leaves a gift cancelled
        ...(settled
          ? {}
          : {
              reason: r.status === "cancelled" ? "grant_canceled" : "recovered",
            }),
      }))
    );
  }
  return msgs;
}

async function refunds(db: DbOrTx): Promise<IMsg[]> {
  const rows = await db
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
    .limit(BATCH);
  const msgs: IMsg[] = [];
  for (const r of rows) {
    const active = r.status === "active";
    msgs.push(
      ...(await emit_share_event(db, {
        donation_id: r.donation_id,
        type: active ? "payment.refunded" : "payment.refund_failed",
        kind: active ? "refund" : "refund_failed",
        ref: r.ref,
        share: r.share,
        ...(active && r.refunded_at ? { occurred_at: r.refunded_at } : {}),
      }))
    );
  }
  return msgs;
}

async function disputes(db: DbOrTx): Promise<IMsg[]> {
  const base = {
    id: donation_disputes.id,
    donation_id: donation_disputes.donation_id,
    status: donation_disputes.status,
    share: donation_disputes.share,
    opened_at: donation_disputes.opened_at,
    closed_at: donation_disputes.closed_at,
  };
  const msgs: IMsg[] = [];

  const opened = await db
    .select(base)
    .from(donation_disputes)
    .innerJoin(
      partner_payments,
      eq(partner_payments.donation_id, donation_disputes.donation_id)
    )
    .where(
      and(
        isNotNull(donation_disputes.share),
        gt(donation_disputes.opened_at, WINDOW),
        no_event(
          partner_payments.npo_id,
          sql`'payment.disputed:' || ${donation_disputes.id}`
        )
      )
    )
    .orderBy(asc(donation_disputes.opened_at))
    .limit(BATCH);
  for (const d of opened) {
    msgs.push(
      ...(await emit_share_event(db, {
        donation_id: d.donation_id,
        type: "payment.disputed",
        kind: "dispute_opened",
        ref: d.id,
        share: d.share ?? 1,
        occurred_at: d.opened_at,
      }))
    );
  }

  // a close is told only for a dispute the site was told opened, and a loss
  // only once its chargeback is on record: the close is written before the
  // reversal, which writes the loss's event sized by the chargeback's take
  const chargeback = alias(donation_takes, "chargeback");
  const closed = await db
    .select({
      ...base,
      share:
        sql<number>`case when ${donation_disputes.status} = 'lost' then ${chargeback.share} else ${donation_disputes.share} end`.mapWith(
          Number
        ),
    })
    .from(donation_disputes)
    .innerJoin(
      partner_payments,
      eq(partner_payments.donation_id, donation_disputes.donation_id)
    )
    .leftJoin(
      chargeback,
      and(
        eq(chargeback.donation_id, donation_disputes.donation_id),
        eq(chargeback.ref, donation_disputes.id),
        eq(chargeback.kind, "dispute"),
        isNotNull(chargeback.chargeback_ref)
      )
    )
    .where(
      and(
        sql`${donation_disputes.status} <> 'open'`,
        gt(donation_disputes.closed_at, WINDOW),
        event_with(
          partner_payments.npo_id,
          sql`'payment.disputed:' || ${donation_disputes.id}`
        ),
        sql`(${donation_disputes.status} <> 'lost' or ${chargeback.id} is not null)`,
        no_event(
          partner_payments.npo_id,
          sql`'payment.dispute_closed:' || ${donation_disputes.id} || ':' || ${donation_disputes.status}`
        )
      )
    )
    .orderBy(asc(donation_disputes.closed_at))
    .limit(BATCH);
  for (const d of closed) {
    msgs.push(...(await emit_dispute_close(db, d)));
  }
  return msgs;
}

async function payout_events(db: DbOrTx): Promise<IMsg[]> {
  const msgs: IMsg[] = [];
  const settled = await db
    .select({
      id: settlements.id,
      npo_id: settlements.npo_id,
      amount: settlements.amount,
      sources: settlements.sources,
      // the column's decoder: an aggregate comes back in pg's text form
      settled_at: sql<string>`min(${payouts.settled_date})`.mapWith(
        payouts.settled_date
      ),
    })
    .from(settlements)
    .innerJoin(partner_tenants, eq(partner_tenants.npo_id, settlements.npo_id))
    .innerJoin(payouts, eq(payouts.settled_id, settlements.id))
    .where(
      and(
        gt(settlements.date, WINDOW),
        // a run the gift's debt netted to nothing moved no money, and is told nothing
        gt(settlements.amount, 0),
        eq(payouts.type, "settled"),
        no_event(
          settlements.npo_id,
          sql`'payout.settled:' || ${settlements.id}`
        )
      )
    )
    .groupBy(settlements.id)
    .limit(BATCH);
  for (const s of settled) {
    if (s.npo_id === null) continue;
    msgs.push(
      ...(await emit_payout_settled(db, {
        npo_id: s.npo_id,
        payout_id: s.id,
        amount_usd: s.amount,
        settled_at: s.settled_at,
        sources: s.sources ?? [],
      }))
    );
  }

  // a return is told only for a grant the site was told settled
  const returned = await db
    .select({
      id: settlements.id,
      npo_id: settlements.npo_id,
      amount: settlements.amount,
    })
    .from(settlements)
    .innerJoin(partner_tenants, eq(partner_tenants.npo_id, settlements.npo_id))
    .where(
      and(
        gt(settlements.date, WINDOW),
        eq(settlements.status, "returned"),
        event_with(
          settlements.npo_id,
          sql`'payout.settled:' || ${settlements.id}`
        ),
        no_event(
          settlements.npo_id,
          sql`'payout.returned:ret_' || ${settlements.id}`
        )
      )
    )
    .limit(BATCH);
  for (const s of returned) {
    if (s.npo_id === null) continue;
    const run = await db
      .select({ type: payouts.type, amount: payouts.amount })
      .from(payouts)
      .where(eq(payouts.settled_id, s.id));
    const whole = run.reduce((n, p) => n + p.amount, 0);
    const back = run
      .filter((p) => p.type === "returned")
      .reduce((n, p) => n + p.amount, 0);
    msgs.push(
      ...(await emit_payout_returned(db, {
        npo_id: s.npo_id,
        payout_id: s.id,
        return_id: `ret_${s.id}`,
        amount_usd: whole > 0 ? (s.amount * back) / whole : s.amount,
        // the return's own time isn't kept: this is when it was recovered
        returned_at: new Date().toISOString(),
      }))
    );
  }
  return msgs;
}

/**
 * writes the events a failed write lost, from the money state that committed
 * without them. nothing redelivers a settle, a refund, a dispute or a payout
 * once its transaction has committed, so the cron's pass rebuilds each missing
 * event under the same dedupe key the original write used: a run that finds
 * the event already there writes nothing, and one that finds it missing
 * writes it late, so it takes a later `seq` than events that followed it
 * (sites don't assume order). a row is read for `WINDOW_MS` after its own
 * time (the payment's, the refund's, the dispute's open or close, the
 * settlement's), and at most `BATCH` rows of each kind per run, oldest
 * first. only what the live path writes is rebuilt: a change it reports to
 * no site stays unreported.
 *
 * reads each lost event's source, one kind at a time: a kind that fails is
 * reported and the rest still run. returns how many events it wrote
 */
export async function reconcile_events(db: DbOrTx): Promise<number> {
  const msgs: IMsg[] = [];
  for (const step of [payments, refunds, disputes, payout_events]) {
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
    data: body,
  });
}

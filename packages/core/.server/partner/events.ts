import { and, asc, desc, eq, gt, gte, sql } from "drizzle-orm";
import { report_error } from "@/errors/report";
import { msg } from "@/queue";
import type { IMsg } from "@/queue/types";
import type { DbOrTx } from "../pg/queries/helpers";
import {
  type IPartnerAmount,
  partner_events,
  partner_tenants,
} from "../pg/schema/partner";
import type { EventType } from "./event-types";

/** events are kept for the pull this long; an older cursor is `cursor_expired` */
export const RETAIN_MS = 90 * 24 * 60 * 60 * 1000;
/** under RETAIN_MS: an event written with its row is still kept while the row
 * is this young, so a rebuild that finds no event under its key inside it
 * knows the write was lost. past it a missing event may be a pruned one, so a
 * rebuild writes nothing rather than send it again */
export const REBUILD_MS = RETAIN_MS - 30 * 24 * 60 * 60 * 1000;
export const PULL_MAX = 100;

export interface IEventInput {
  npo_id: number;
  type: EventType;
  /** names what the event reports, so a repeated processor delivery of the
   * same change writes nothing a second time */
  dedupe_key: string;
  data: Record<string, unknown>;
  /** the reversal's id, for events a reversal is read back from */
  ref?: string;
}

export interface IEnvelope {
  id: string;
  seq: number;
  type: string;
  created_at: string;
  data: Record<string, unknown>;
}

/**
 * writes one event in the caller's transaction, after the change it reports,
 * and returns the push messages to send once that transaction commits.
 *
 * the tenant row is locked to take the next `seq` and the lock is held to
 * commit, so seqs rise in commit order: a reader that has seen `n` never finds
 * a new event below it. emit last in the transaction to keep the lock short.
 *
 * it runs in a savepoint and never throws: an event that can't be written is
 * reported and skipped, and the money movement around it stands. a nonprofit
 * with no tenant has no events, and a dedupe key already on record writes none
 */
export async function emit_event(tx: DbOrTx, e: IEventInput): Promise<IMsg[]> {
  try {
    return await tx.transaction((sp) => write_event(sp, e));
  } catch (err) {
    report_error(err, { where: "partner-event", type: e.type });
    return [];
  }
}

/** `emit_event` for events that are told together or not at all: one that
 * can't be written throws, so the savepoint around them all rolls back */
export async function write_event(tx: DbOrTx, e: IEventInput): Promise<IMsg[]> {
  const [tenant] = await tx
    .select({ seq: partner_tenants.event_seq })
    .from(partner_tenants)
    .where(eq(partner_tenants.npo_id, e.npo_id))
    .for("update");
  if (!tenant) return [];
  const [seen] = await tx
    .select({ id: partner_events.id })
    .from(partner_events)
    .where(
      and(
        eq(partner_events.npo_id, e.npo_id),
        eq(partner_events.dedupe_key, e.dedupe_key)
      )
    );
  if (seen) return [];
  const seq = tenant.seq + 1;
  const id = `evt_${crypto.randomUUID()}`;
  await tx
    .update(partner_tenants)
    .set({ event_seq: seq })
    .where(eq(partner_tenants.npo_id, e.npo_id));
  await tx.insert(partner_events).values({
    id,
    npo_id: e.npo_id,
    seq,
    type: e.type,
    dedupe_key: e.dedupe_key,
    ref: e.ref ?? null,
    data: e.data,
    // read after the tenant lock is granted, so it rises with seq;
    // `now()` is the transaction's start and need not
    created_at: sql`clock_timestamp()`,
    next_attempt_at: sql`now()`,
  });
  return [msg("partner-event", { id })];
}

/**
 * runs event work in a savepoint of the caller's transaction. a statement that
 * fails on the server aborts the whole Postgres transaction, so a try/catch
 * alone would leave the money change around it unable to commit: the savepoint
 * is what rolls back to before the event work and lets the transaction go on.
 * a failure is reported and answers no messages
 */
export async function guarded(
  tx: DbOrTx,
  work: (sp: DbOrTx) => Promise<IMsg[]>
): Promise<IMsg[]> {
  try {
    return await tx.transaction((sp) => work(sp));
  } catch (err) {
    report_error(err, { where: "partner-event" });
    return [];
  }
}

/** sends the push messages an event write returned, after the commit. a push
 * that can't be sent is left to the retry sweep and the pull */
export async function push_events(msgs: IMsg[]): Promise<void> {
  if (msgs.length === 0) return;
  try {
    // loaded on use: the queue client is built off env at import, which the
    // payout and refund code that only writes events must not need
    const { schedule } = await import("../kit/queue");
    await schedule(...msgs);
  } catch (err) {
    report_error(err, { where: "partner-event-push" });
  }
}

const envelope = (r: typeof partner_events.$inferSelect): IEnvelope => ({
  id: r.id,
  seq: r.seq,
  type: r.type,
  created_at: new Date(r.created_at).toISOString(),
  data: r.data,
});

export async function event_get(
  db: DbOrTx,
  id: string
): Promise<typeof partner_events.$inferSelect | null> {
  const [row] = await db
    .select()
    .from(partner_events)
    .where(eq(partner_events.id, id));
  return row ?? null;
}

export type PullResult =
  | { expired: false; events: IEnvelope[]; next_cursor: number }
  | { expired: true; newest_seq: number };

/** the tenant's events after `after`, oldest first. seqs are gap-free, so a
 * cursor is expired when the first event still kept is past `after + 1`, and
 * a cursor past the tenant's newest seq was never handed out.
 *
 * the page is one statement, and it is what is checked: the cursor is judged
 * against the rows it returns, never against an earlier read that the 90-day
 * cleanup can outrun. the tenant's newest seq is read before the page, so an
 * empty page below it means those events are gone. a page never steps over a
 * missing seq: it ends before the first hole, and the next pull from there
 * is refused */
export async function events_pull(
  db: DbOrTx,
  npo_id: number,
  after: number,
  limit: number,
  now = Date.now()
): Promise<PullResult> {
  const cutoff = new Date(now - RETAIN_MS).toISOString();
  const [tenant] = await db
    .select({ seq: partner_tenants.event_seq })
    .from(partner_tenants)
    .where(eq(partner_tenants.npo_id, npo_id));
  const newest_seq = tenant?.seq ?? 0;
  const expired = { expired: true, newest_seq } as const;
  if (after > newest_seq) return expired;
  const rows = await db
    .select()
    .from(partner_events)
    .where(
      and(
        eq(partner_events.npo_id, npo_id),
        gt(partner_events.seq, after),
        gte(partner_events.created_at, cutoff)
      )
    )
    .orderBy(asc(partner_events.seq))
    .limit(limit);
  if (after > 0) {
    // nothing kept above `after`, or the first kept is past the next seq
    if (rows.length === 0 ? after < newest_seq : rows[0].seq !== after + 1) {
      return expired;
    }
  }
  let end = rows.length;
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].seq !== rows[i - 1].seq + 1) {
      end = i;
      break;
    }
  }
  const events = rows.slice(0, end).map(envelope);
  return {
    expired: false,
    events,
    next_cursor: events.length > 0 ? events[events.length - 1].seq : after,
  };
}

/** the reversal as its newest event holds it; null when this tenant has none */
export async function reversal_get(
  db: DbOrTx,
  npo_id: number,
  id: string
): Promise<Record<string, unknown> | null> {
  const [row] = await db
    .select({ data: partner_events.data })
    .from(partner_events)
    .where(and(eq(partner_events.npo_id, npo_id), eq(partner_events.ref, id)))
    .orderBy(desc(partner_events.seq))
    .limit(1);
  return row?.data ?? null;
}

const PARTS = [
  "gift",
  "gift_fee_cover",
  "contribution",
  "contribution_fee_cover",
] as const;

export const whole_of = (parts: IPartnerAmount) =>
  PARTS.reduce((n, k) => n + parts[k], 0);

/** `total` minor units over the four parts in proportion, above the whole as
 * well as under it: what a crypto deposit's value, or what a pledge
 * brought in, restates them as, and what a reversal takes of them */
export function restate_amount(
  parts: IPartnerAmount,
  total: number
): IPartnerAmount {
  const keys = PARTS;
  const whole = whole_of(parts);
  if (whole === 0) return { ...parts, gift: total };
  const out = { ...parts };
  let given = 0;
  const rem: Array<[(typeof keys)[number], number]> = [];
  for (const k of keys) {
    const exact = (parts[k] * total) / whole;
    out[k] = Math.floor(exact);
    given += out[k];
    rem.push([k, exact - out[k]]);
  }
  rem.sort((a, b) => b[1] - a[1]);
  for (let i = 0; given < total; i++, given++) out[rem[i % 4][0]] += 1;
  return out;
}

/** the part of a readiness body its revision covers, which its event carries.
 * the currencies' terms are left out: the rates in them are the same for every
 * nonprofit and move several times a day. `currencies` still names each code */
export const revised_part = <T extends object>(
  body: T
): Omit<T, "currency_options"> => {
  const { currency_options: _, ...rest } = body as T & {
    currency_options?: unknown;
  };
  return rest;
};

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { report_error } from "#/errors/report";
import type { IMsg } from "@/queue/types";
import type { DbOrTx } from "../pg/queries/helpers";
import { bal_txs } from "../pg/schema/bal-tx";
import { partner_events, partner_tenants } from "../pg/schema/partner";
import { ACCOUNT, type TxKind, tx_kind } from "./dashboard/rows";
import type { EventType } from "./event-types";
import { emit_event } from "./events";
import { BATCH, no_event, WINDOW } from "./reconcile";

/** an instant as the events write it: UTC, to the millisecond */
export const iso_ms = (col: unknown) =>
  sql<string>`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** a numeric as its exact decimal text, with no trailing zeros */
const dec = (col: unknown) => sql<string>`trim_scale(${col})::text`;

/** USD as integer cents, rounded in Postgres so no float touches it */
const cents = (col: unknown) =>
  sql<number>`round(${col} * 100)::int8`.mapWith(Number);

const TYPE_OF: Record<TxKind, EventType> = {
  donation: "balance.credited",
  interest: "balance.credited",
  dividend: "balance.credited",
  transfer: "balance.moved",
  grant: "balance.withdrawn",
  refund: "balance.refunded",
  adjustment: "balance.adjusted",
};

/** what an entry event and its history item read from a balance tx */
export const entry_cols = {
  id: bal_txs.id,
  npo_id: bal_txs.npo_id,
  account: bal_txs.account,
  account_other: bal_txs.account_other,
  account_other_id: bal_txs.account_other_id,
  status: bal_txs.status,
  bal_begin: bal_txs.bal_begin,
  bal_end: bal_txs.bal_end,
  created_at: iso_ms(bal_txs.date_created),
  updated_at: iso_ms(bal_txs.date_updated),
  amount_minor: sql<number>`abs(round(${bal_txs.amount} * 100))::int8`.mapWith(
    Number
  ),
  units: sql<string>`trim_scale(abs(${bal_txs.amount_units}))::text`,
  before_minor: cents(bal_txs.bal_begin),
  after_minor: cents(bal_txs.bal_end),
  before_units: dec(bal_txs.bal_begin),
  after_units: dec(bal_txs.bal_end),
};

export interface IEntryRow {
  id: string;
  npo_id: number;
  account: "liq" | "lock" | string;
  account_other: string | null;
  account_other_id: string | null;
  status: string;
  bal_begin: number;
  bal_end: number;
  created_at: string;
  updated_at: string;
  amount_minor: number;
  units: string;
  before_minor: number;
  after_minor: number;
  before_units: string;
  after_units: string;
}

export interface IBalanceEntry {
  entry_id: string;
  account: "savings" | "investments";
  kind: TxKind;
  direction: "in" | "out";
  status: string;
  /** USD cents, never negative: `direction` gives the sign. for investments
   * the USD value when the entry was written */
  amount_minor: number;
  /** savings only: the balance around the entry, in cents */
  balance_before_minor: number | null;
  balance_after_minor: number | null;
  /** investments only, as exact decimal text */
  units: string | null;
  units_before: string | null;
  units_after: string | null;
  created_at: string;
  updated_at: string;
}

/** a savings (`liq`) or investments (`lock`) tx as the site's memo line reads
 * it, and the event type it is told as */
export function balance_entry(r: IEntryRow): {
  type: EventType;
  data: IBalanceEntry;
} {
  const m = tx_kind(r as Parameters<typeof tx_kind>[0]);
  const lock = r.account === "lock";
  return {
    type: TYPE_OF[m.kind],
    data: {
      entry_id: r.id,
      account: ACCOUNT[lock ? "lock" : "liq"],
      kind: m.kind,
      direction: m.in ? "in" : "out",
      status: r.status,
      amount_minor: r.amount_minor,
      balance_before_minor: lock ? null : r.before_minor,
      balance_after_minor: lock ? null : r.after_minor,
      units: lock ? r.units : null,
      units_before: lock ? r.before_units : null,
      units_after: lock ? r.after_units : null,
      created_at: r.created_at,
      updated_at: r.updated_at,
    },
  };
}

/** one event per entry per status: a pending investments move is told again
 * once it is approved or rejected */
const entry_key = sql`'balance:' || ${bal_txs.id} || ':' || ${bal_txs.status}`;

export interface IMark {
  mark_id: string;
  date: string;
  units: string;
  price: string;
  value_minor: number;
}

export const mark_of = (npo_id: number, r: Omit<IMark, "mark_id">): IMark => ({
  mark_id: `mark:${npo_id}:${r.date}`,
  date: r.date,
  units: r.units,
  price: r.price,
  value_minor: r.value_minor,
});

/**
 * the daily price of the Sustainability Fund as one nonprofit holds it. `l` is
 * a daily nav log and `npo` the nonprofit's id: the units it held at that log
 * (`h`) and at the day before's (`p`, so the day its units reach zero is still
 * told). a nonprofit that held none either day has no mark
 */
const held = (npo: unknown) => sql`
  left join nav_holders h on h.date = l.date and h.npo_id = ${npo}
  left join nav_holders p on p.npo_id = ${npo} and p.date = (
    select max(q.date) from nav_logs q where q.is_day is true and q.date < l.date
  )`;
const held_where = sql`l.is_day is true and (coalesce(h.units, 0) > 0 or coalesce(p.units, 0) > 0)`;
/** the mark's columns, all as text so every driver reads them alike */
export const mark_cols = sql`
  to_char(l.date at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as date,
  trim_scale(coalesce(h.units, 0))::text as units,
  trim_scale(l.price)::text as price,
  round(coalesce(h.units, 0) * l.price * 100)::int8::text as value_minor`;
export const marks_from = (npo: unknown) =>
  sql`from nav_logs l ${held(npo)} where ${held_where}`;

type Entry = Awaited<ReturnType<typeof entry_rows>>[number];
const entry_rows = (db: DbOrTx) => db.select(entry_cols).from(bal_txs);

/**
 * tells one entry at the status a sweep read it at. the row is locked and read
 * again first, so a sweep that read it before it moved on (pending, then final)
 * can't tell the old status after a later sweep told the new one: it finds the
 * status changed and leaves the entry to the next run. a row a writer holds is
 * skipped the same way, and one that fails is reported while the rest still run
 */
export async function tell_entry(db: DbOrTx, read: Entry): Promise<IMsg[]> {
  try {
    return await db.transaction(async (tx) => {
      const [now] = await entry_rows(tx)
        .where(eq(bal_txs.id, read.id))
        .for("update", { skipLocked: true });
      if (!now || now.status !== read.status) return [];
      const e = balance_entry(now);
      return emit_event(tx, {
        npo_id: now.npo_id,
        type: e.type,
        dedupe_key: `balance:${now.id}:${now.status}`,
        data: { ...e.data },
      });
    });
  } catch (err) {
    report_error(err, { where: "partner-balance-events", tx_id: read.id });
    return [];
  }
}

/**
 * writes the balance events of every tenant: one per savings or investments
 * entry per status it reached, and one per daily Fund price for a nonprofit
 * holding units. read from the balance txs and nav logs rather than written
 * with them, so no money path changes and a correction staff write by hand is
 * told too. a change from before the tenant existed, or older than
 * `REBUILD_MS`, is not told: the history read has it. at most `BATCH` of each
 * per run, oldest first
 */
export async function balance_events(db: DbOrTx): Promise<IMsg[]> {
  const msgs: IMsg[] = [];
  const entries = await db
    .select(entry_cols)
    .from(bal_txs)
    .innerJoin(partner_tenants, eq(partner_tenants.npo_id, bal_txs.npo_id))
    .where(
      and(
        inArray(bal_txs.account, ["liq", "lock"]),
        sql`${bal_txs.date_updated} > greatest(${partner_tenants.created_at}, ${WINDOW})`,
        no_event(bal_txs.npo_id, entry_key)
      )
    )
    .orderBy(asc(bal_txs.date_updated), asc(bal_txs.id))
    .limit(BATCH);
  for (const r of entries) msgs.push(...(await tell_entry(db, r)));

  const marks = await db.execute<{
    npo_id: number | string;
    date: string;
    units: string;
    price: string;
    value_minor: string;
  }>(sql`
    select t.npo_id, ${mark_cols}
    from nav_logs l
    join ${partner_tenants} t
      on l.date > greatest(t.created_at, ${WINDOW})
    ${held(sql`t.npo_id`)}
    where ${held_where}
      and not exists (
        select 1 from ${partner_events} e
        where e.npo_id = t.npo_id
          and e.dedupe_key = 'balance.marked:' || to_char(l.date at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      )
    order by l.date, t.npo_id
    limit ${BATCH}
  `);
  for (const r of marks.rows) {
    const npo_id = Number(r.npo_id);
    const data = mark_of(npo_id, { ...r, value_minor: Number(r.value_minor) });
    msgs.push(
      ...(await emit_event(db, {
        npo_id,
        type: "balance.marked",
        dedupe_key: `balance.marked:${r.date}`,
        data: { ...data },
      }))
    );
  }
  return msgs;
}

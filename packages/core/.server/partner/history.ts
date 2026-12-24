import { and, eq, inArray, sql } from "drizzle-orm";
import { DELIVERED_STATES } from "@/payouts/wise-path";
import { sent_fields } from "../payouts/sent-figures";
import type { DbOrTx } from "../pg/queries/helpers";
import { decode_cursor, encode_cursor } from "../pg/queries/helpers";
import { bal_txs } from "../pg/schema/bal-tx";
import { partner_events } from "../pg/schema/partner";
import { payouts, settlements } from "../pg/schema/payout";
import {
  balance_entry,
  entry_cols,
  mark_cols,
  mark_of,
  marks_from,
} from "./balance-events";
import { partner_payment_ids_by_run } from "./payment-events";

export const HISTORY_MAX = 100;

export type HistoryType =
  | "balance.credited"
  | "balance.moved"
  | "balance.withdrawn"
  | "balance.refunded"
  | "balance.adjusted"
  | "balance.marked"
  | "balance.opening"
  | "balance.correction"
  | "payout.settled"
  | "payout.returned";

export interface IHistoryItem {
  id: string;
  type: HistoryType;
  at: string;
  data: Record<string, unknown>;
}

/** where a page ends: the last item's instant (to the microsecond), its rank
 * among items at that instant, its place among the Savings entries at that
 * instant (0 for any other item), and its id */
type IKey = {
  k: string;
  r: number;
  o: number;
  id: string;
};

const ISO_US = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** the key a `next_cursor` holds, or null when it isn't one this read handed
 * out */
export function history_cursor(c: string): IKey | null {
  if (c.length > 400 || !/^[A-Za-z0-9_-]+$/.test(c)) return null;
  try {
    const raw = decode_cursor(c);
    if (
      raw &&
      typeof raw.k === "string" &&
      ISO_US.test(raw.k) &&
      !Number.isNaN(Date.parse(raw.k)) &&
      (raw.r === 0 || raw.r === 1 || raw.r === 2) &&
      typeof raw.o === "number" &&
      Number.isSafeInteger(raw.o) &&
      raw.o >= 0 &&
      typeof raw.id === "string" &&
      raw.id.length > 0 &&
      raw.id.length <= 200
    ) {
      return { k: raw.k, r: raw.r, o: raw.o, id: raw.id };
    }
  } catch {
    // not base64url json
  }
  return null;
}

type IRow = {
  k: string;
  at: string;
  r: number | string;
  o: string;
  id: string;
  src: "entry" | "opening" | "correction" | "mark" | "settled" | "returned";
  ref: string;
  minor: string | null;
  t1: string | null;
  t2: string | null;
};

/** a recorded event of the nonprofit's whose key is `prefix` and the run id */
const told_run = (npo_id: number, prefix: string, run: unknown) => sql`
  select 1 from ${partner_events} e
  where e.npo_id = ${npo_id} and e.dedupe_key = ${prefix} || ${run}`;

/** a payout settled as the rebuild counts it (reconcile.ts `payout_events`):
 * money moved, and the run is stored delivered (`DELIVERED_STATES`: sent by
 * Wise, paid another way, or a run's `settled` from before Wise's own states
 * were kept) or a payout still carries the day it did.
 * dated as it was told while that event is kept, so a later bounce, late
 * delivery or re-send doesn't move it; else by the first day a payout of it
 * settled, else by the run's own date. a
 * re-send clears that day from a returned run's payouts, so a run whose
 * payouts were all re-sent is kept while both its settle and its return are
 * still recorded, and read as they were told. with either gone it is left
 * out: the two net to nothing, and one without the other would not */
const settled_runs = (npo_id: number) => sql`
  select s.id, s.status,
    coalesce(
      (
        select (e.data->>'settled_at')::timestamptz from ${partner_events} e
        where e.npo_id = ${npo_id} and e.dedupe_key = 'payout.settled:' || s.id
      ),
      (
        select min(p.settled_date) from ${payouts} p
        where p.npo_id = ${npo_id} and p.settled_id = s.id
      ),
      s.date
    ) as at
  from ${settlements} s
  where s.npo_id = ${npo_id} and s.amount > 0 and (
    s.status in (${sql.join(
      DELIVERED_STATES.map((x) => sql`${x}`),
      sql`, `
    )})
    or (s.status = 'returned' and (
      exists (
        select 1 from ${payouts} p
        where p.npo_id = ${npo_id} and p.settled_id = s.id
          and p.settled_date is not null
      )
      or (
        exists (${told_run(npo_id, "payout.settled:", sql`s.id`)})
        and exists (${told_run(npo_id, "payout.returned:ret_", sql`s.id`)})
      )
    ))
  )`;

/** a returned run's payouts that came back: returned, a loss refund in
 * flight, and a loss since reversed */
const BACK = ["returned", "refunded_loss", "refunded"];

/**
 * one nonprofit's whole savings, investments and payout history, oldest
 * first, as the stream a hosted site replays into its memo lines and books:
 * every savings and investments entry (at its creation, with its current
 * status), each daily Fund price it held units at, what Savings held before
 * its first entry (`balance.opening`), each place a Savings entry's starting
 * balance differs from the one before's ending (`balance.correction`), and
 * every settled payout and its return. ids are stable across reads; an entry
 * shares its `entry_id` with its events
 */
export async function history_page(
  db: DbOrTx,
  npo_id: number,
  after: IKey | null,
  limit: number
): Promise<{ items: IHistoryItem[]; next: IKey | null }> {
  const since = after
    ? sql`(at, r, o, id collate "C") > (${after.k}::timestamptz, ${after.r}, ${after.o}, ${after.id} collate "C")`
    : sql`true`;
  const page = await db.execute<IRow>(sql`
    with liq as (
      select id, date_created as at,
        round(bal_begin * 100)::int8 as before_minor,
        lag(round(bal_end * 100)::int8) over w as prev_after,
        row_number() over w as n
      from ${bal_txs}
      where npo_id = ${npo_id} and account = 'liq' and status <> 'cancelled'
      -- entries booked at one instant (a batch settlement) chain by balance,
      -- not id: credits rise from the lowest start, debits fall from the
      -- highest, so a sound batch never reads as a gap
      window w as (
        order by date_created,
          case when bal_end >= bal_begin then bal_begin else -bal_begin end,
          id
      )
    ),
    -- an entry's place among the Savings entries booked at its instant, in
    -- w's order, so items list each after the one it chains from. cancelled
    -- entries keep their place: counting only live ones (as n does) would let
    -- a cancel shift a sibling's place under a cursor and skip it
    place as (
      select id, row_number() over (
        partition by date_created
        order by
          case when bal_end >= bal_begin then bal_begin else -bal_begin end,
          id
      ) as o
      from ${bal_txs}
      where npo_id = ${npo_id} and account = 'liq'
    ),
    paid as (${settled_runs(npo_id)}),
    items as (
      select b.date_created as at, 1 as r, coalesce(place.o, 0) as o,
        'entry:' || b.id as id, 'entry' as src, b.id as ref,
        null::int8 as minor, null::text as t1, null::text as t2
      from ${bal_txs} b
      left join place on place.id = b.id
      where b.npo_id = ${npo_id} and b.account in ('liq', 'lock')
      union all
      select at, 0, 0, 'opening:savings', 'opening', id, before_minor, null, null
      from liq where n = 1 and before_minor <> 0
      union all
      select at, 0, 0, 'correction:' || id, 'correction', id,
        before_minor - prev_after, null, null
      from liq where n > 1 and before_minor <> prev_after
      union all
      select m.at, 1, 0, 'mark:' || ${npo_id}::text || ':' || m.date, 'mark',
        m.date, m.value_minor::int8, m.units, m.price
      from (select l.date as at, ${mark_cols} ${marks_from(npo_id)}) m
      union all
      select at, 1, 0, 'payout:' || id, 'settled', id, null, null, null
      from paid
      union all
      select at, 2, 0, 'return:ret_' || id, 'returned', id, null, null, null
      from paid
      where status = 'returned' and (
        exists (
          select 1 from ${payouts} p
          where p.npo_id = ${npo_id} and p.settled_id = paid.id
            and p.type in (${sql.join(
              BACK.map((t) => sql`${t}`),
              sql`, `
            )})
        )
        or exists (${told_run(npo_id, "payout.returned:ret_", sql`paid.id`)})
      )
    )
    select
      to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as k,
      to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
      r, o::text as o, id, src, ref, minor::text as minor, t1, t2
    from items
    where ${since}
    order by items.at, r, items.o, id collate "C"
    limit ${limit + 1}
  `);
  const rows = page.rows.slice(0, limit);
  const more = page.rows.length > limit;
  const items = await enrich(db, npo_id, rows);
  const last = rows[rows.length - 1];
  return {
    items,
    next:
      more && last
        ? { k: last.k, r: Number(last.r), o: Number(last.o), id: last.id }
        : null,
  };
}

async function enrich(
  db: DbOrTx,
  npo_id: number,
  rows: IRow[]
): Promise<IHistoryItem[]> {
  const of = (src: IRow["src"]) =>
    rows.filter((r) => r.src === src).map((r) => r.ref);

  const entry_ids = of("entry");
  const entries = new Map(
    (entry_ids.length
      ? await db
          .select(entry_cols)
          .from(bal_txs)
          .where(
            and(eq(bal_txs.npo_id, npo_id), inArray(bal_txs.id, entry_ids))
          )
      : []
    ).map((e) => [e.id, balance_entry(e)])
  );

  // a payout the site was already told of reads as it was told
  const keys = [
    ...of("settled").map((id) => `payout.settled:${id}`),
    ...of("returned").map((id) => `payout.returned:ret_${id}`),
  ];
  const told = new Map(
    (keys.length
      ? await db
          .select({ key: partner_events.dedupe_key, data: partner_events.data })
          .from(partner_events)
          .where(
            and(
              eq(partner_events.npo_id, npo_id),
              inArray(partner_events.dedupe_key, keys)
            )
          )
      : []
    ).map((e) => [e.key, e.data])
  );
  const run_ids = [...new Set([...of("settled"), ...of("returned")])];
  const runs = new Map(
    (run_ids.length
      ? await db
          .select({
            id: settlements.id,
            amount: settlements.amount,
            sources: settlements.sources,
            arrived_minor: settlements.arrived_minor,
            arrived_currency: settlements.arrived_currency,
            fee_minor: settlements.fee_minor,
          })
          .from(settlements)
          .where(inArray(settlements.id, run_ids))
      : []
    ).map((s) => [s.id, s])
  );
  const returned_ids = of("returned");
  const run_payouts = returned_ids.length
    ? await db
        .select({
          settled_id: payouts.settled_id,
          type: payouts.type,
          amount: payouts.amount,
        })
        .from(payouts)
        .where(
          and(
            eq(payouts.npo_id, npo_id),
            inArray(payouts.settled_id, returned_ids)
          )
        )
    : [];
  const untold = of("settled").filter(
    (id) => !told.get(`payout.settled:${id}`)
  );
  const payment_ids = await partner_payment_ids_by_run(
    db,
    npo_id,
    new Map(untold.map((id) => [id, runs.get(id)?.sources ?? []]))
  );

  const out: IHistoryItem[] = [];
  for (const r of rows) {
    const minor = r.minor === null ? 0 : Number(r.minor);
    switch (r.src) {
      case "entry": {
        const e = entries.get(r.ref);
        // deleted between the two reads
        if (!e) continue;
        out.push({
          id: r.id,
          type: e.type as HistoryType,
          at: r.at,
          data: { ...e.data },
        });
        break;
      }
      case "opening":
        out.push({
          id: r.id,
          type: "balance.opening",
          at: r.at,
          data: { account: "savings", balance_minor: minor },
        });
        break;
      case "correction":
        out.push({
          id: r.id,
          type: "balance.correction",
          at: r.at,
          data: {
            account: "savings",
            amount_minor: Math.abs(minor),
            direction: minor > 0 ? "in" : "out",
            before_entry_id: r.ref,
          },
        });
        break;
      case "mark":
        out.push({
          id: r.id,
          type: "balance.marked",
          at: r.at,
          data: {
            ...mark_of(npo_id, {
              date: r.ref,
              units: r.t1 ?? "0",
              price: r.t2 ?? "0",
              value_minor: minor,
            }),
          },
        });
        break;
      case "settled": {
        const seen = told.get(`payout.settled:${r.ref}`);
        const s = runs.get(r.ref);
        if (!seen && !s) continue;
        out.push({
          id: r.id,
          type: "payout.settled",
          at: r.at,
          data: seen
            ? // an event recorded without the figures says they are unknown
              { ...sent_fields(undefined), ...seen }
            : {
                payout_id: r.ref,
                amount: Math.round((s?.amount ?? 0) * 100),
                currency: "USD",
                settled_at: r.at,
                payment_ids: payment_ids.get(r.ref) ?? [],
                ...sent_fields(s),
              },
        });
        break;
      }
      case "returned": {
        const seen = told.get(`payout.returned:ret_${r.ref}`);
        const s = runs.get(r.ref);
        const run = run_payouts.filter((p) => p.settled_id === r.ref);
        const whole = run.reduce((n, p) => n + p.amount, 0);
        const back = run
          .filter((p) => BACK.includes(p.type))
          .reduce((n, p) => n + p.amount, 0);
        if (!seen && (!s || whole <= 0)) continue;
        out.push({
          id: r.id,
          type: "payout.returned",
          at: r.at,
          data: seen ?? {
            return_id: `ret_${r.ref}`,
            payout_id: r.ref,
            amount: Math.round((((s?.amount ?? 0) * back) / whole) * 100),
            currency: "USD",
            // the return's own time isn't kept
            returned_at: null,
          },
        });
        break;
      }
    }
  }
  return out;
}

export const history_next = (k: IKey | null) => (k ? encode_cursor(k) : null);

import { asc, eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { IBalanceTx } from "@/balance-txs";
import { seed_npo } from "$/__tests__/fixtures/funds";
import { events_of } from "$/__tests__/fixtures/partner";

const schedule = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../kit/queue", () => ({ schedule }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

const { bal_txs } = await import("../pg/schema/bal-tx");
const { nav_holders, nav_log_positions, nav_logs } =
  await import("../pg/schema/nav");
const { npos } = await import("../pg/schema/npo");
const { partner_events, partner_keys, partner_tenants } =
  await import("../pg/schema/partner");
const { create_test_db } = await import("../pg/test-utils/pglite");
const { mint_key } = await import("./keys");
const { balance_events, entry_cols, tell_entry } =
  await import("./balance-events");
const { BATCH } = await import("./reconcile");

type Db = Parameters<typeof balance_events>[0];
const as_db = (x: unknown) => x as Db;

let t: Awaited<ReturnType<typeof create_test_db>>;
const db = () => as_db(t.db);

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  report_error.mockClear();
  await t.db.delete(partner_events);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(bal_txs);
  await t.db.delete(nav_holders);
  await t.db.delete(nav_log_positions);
  await t.db.delete(nav_logs);
  await t.db.delete(npos);
});

const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

let n = 0;
/** a nonprofit with a site key, made a tenant `days` ago */
const tenant = async (days = 10) => {
  n += 1;
  const npo = (await seed_npo(t.db, { registration_number: `EIN-BE${n}` }))!;
  await mint_key(db(), { npo_id: npo.id, minted_by: null });
  await t.db
    .update(partner_tenants)
    .set({ created_at: ago(days * DAY) })
    .where(eq(partner_tenants.npo_id, npo.id));
  return npo.id;
};

const put_tx = async (tx: Partial<IBalanceTx> & { npo_id: number }) => {
  const at = tx.date_created ?? ago(DAY);
  const row = {
    id: `tx-${++n}`,
    date_created: at,
    date_updated: at,
    account: "liq" as const,
    bal_begin: 0,
    bal_end: 0,
    amount: 0,
    amount_units: 0,
    status: "final" as const,
    account_other_id: null,
    account_other: null,
    ...tx,
  };
  await t.db.insert(bal_txs).values(row);
  return row.id;
};

/** a nav log, with the position a log must have to commit */
const nav_log = (date: string, price: number, is_day = true) =>
  t.db.transaction(async (pg) => {
    await pg
      .insert(nav_logs)
      .values({ date, reason: "test", units: 100, price, is_day });
    await pg.insert(nav_log_positions).values({
      date,
      ticker: "CASH",
      qty: 100 * price,
      price: 1,
      value: 100 * price,
      price_date: date,
    });
  });

const data_of = async (npo_id: number) =>
  (await events_of(t.db, npo_id)).map(
    (e) =>
      ({ type: e.type, ...e.data }) as { type: string; [k: string]: unknown }
  );

const rows_of = (npo_id: number) =>
  t.db
    .select()
    .from(partner_events)
    .where(eq(partner_events.npo_id, npo_id))
    .orderBy(asc(partner_events.seq));

describe("balance_events", () => {
  test("tells a savings credit in cents and an investments move in exact units, once", async () => {
    const npo = await tenant();
    const at = ago(2 * DAY);
    const credit = await put_tx({
      npo_id: npo,
      account: "liq",
      account_other: "donation",
      account_other_id: "don-1",
      bal_begin: 100.5,
      bal_end: 125.75,
      amount: 25.25,
      amount_units: 25.25,
      date_created: at,
    });
    const moved_at = ago(DAY);
    const move = await put_tx({
      npo_id: npo,
      date_created: moved_at,
      account: "lock",
      account_other: "liq",
      account_other_id: "liq-1",
      status: "pending",
      bal_begin: 12.5,
      bal_end: 10.123456789,
      amount: 30,
      amount_units: 2.376543211,
    });

    const msgs = await balance_events(db());

    expect(msgs).toHaveLength(2);
    expect(await data_of(npo)).toEqual([
      {
        type: "balance.credited",
        entry_id: credit,
        account: "savings",
        kind: "donation",
        direction: "in",
        status: "final",
        amount_minor: 2525,
        balance_before_minor: 10050,
        balance_after_minor: 12575,
        units: null,
        units_before: null,
        units_after: null,
        created_at: at,
        updated_at: at,
      },
      {
        type: "balance.moved",
        entry_id: move,
        account: "investments",
        kind: "transfer",
        direction: "out",
        status: "pending",
        amount_minor: 3000,
        balance_before_minor: null,
        balance_after_minor: null,
        units: "2.376543211",
        units_before: "12.5",
        units_after: "10.123456789",
        created_at: moved_at,
        updated_at: moved_at,
      },
    ]);

    // a second run finds both told
    expect(await balance_events(db())).toEqual([]);
    expect(await events_of(t.db, npo)).toHaveLength(2);
  });

  test("tells a pending investments entry again when it is approved, and again when it is cancelled", async () => {
    const npo = await tenant();
    const id = await put_tx({
      npo_id: npo,
      account: "lock",
      account_other: "grant",
      account_other_id: "grant-1",
      status: "pending",
      bal_begin: 5,
      bal_end: 4,
      amount: 12,
      amount_units: 1,
    });
    await balance_events(db());
    const approved = ago(DAY / 2);
    await t.db
      .update(bal_txs)
      .set({ status: "final", date_updated: approved })
      .where(eq(bal_txs.id, id));
    await balance_events(db());
    await t.db
      .update(bal_txs)
      .set({ status: "cancelled", date_updated: ago(DAY / 4) })
      .where(eq(bal_txs.id, id));
    await balance_events(db());

    const told = await rows_of(npo);
    expect(told.map((e) => [e.type, e.dedupe_key, e.data.status])).toEqual([
      ["balance.withdrawn", `balance:${id}:pending`, "pending"],
      ["balance.withdrawn", `balance:${id}:final`, "final"],
      ["balance.withdrawn", `balance:${id}:cancelled`, "cancelled"],
    ]);
    expect(told[1].data.updated_at).toBe(approved);
  });

  test("a sweep that read an entry before it was approved tells no pending after the approval was told", async () => {
    const npo = await tenant();
    const id = await put_tx({
      npo_id: npo,
      account: "lock",
      account_other: "grant",
      account_other_id: "grant-1",
      status: "pending",
      bal_begin: 5,
      bal_end: 4,
      amount: 12,
      amount_units: 1,
    });
    // a slow sweep reads the entry while it is pending
    const [stale] = await t.db
      .select(entry_cols)
      .from(bal_txs)
      .where(eq(bal_txs.id, id));
    // it is approved, and a second sweep tells the approval
    await t.db
      .update(bal_txs)
      .set({ status: "final", date_updated: ago(DAY / 2) })
      .where(eq(bal_txs.id, id));
    await balance_events(db());
    // the slow sweep now reaches its stale read
    expect(await tell_entry(db(), stale)).toEqual([]);

    const told = await rows_of(npo);
    expect(told.map((e) => e.dedupe_key)).toEqual([`balance:${id}:final`]);
    expect(report_error).not.toHaveBeenCalled();
  });

  test("an adjustment's direction follows the balance, a refund reads as money out, and a dividend is a credit", async () => {
    const npo = await tenant();
    await put_tx({
      npo_id: npo,
      account_other: "adjustment",
      bal_begin: 10,
      bal_end: 7,
      amount: 3,
      date_created: ago(3 * DAY),
    });
    await put_tx({
      npo_id: npo,
      account_other: "refund",
      account_other_id: "don-9",
      bal_begin: 7,
      bal_end: 6,
      amount: 1,
      date_created: ago(2 * DAY),
    });
    await put_tx({
      npo_id: npo,
      account: "lock",
      account_other: "dividend",
      account_other_id: "div-1",
      bal_begin: 1,
      bal_end: 1.5,
      amount: 6,
      amount_units: 0.5,
    });
    await balance_events(db());

    expect(
      (await data_of(npo)).map((e) => [e.type, e.kind, e.direction])
    ).toEqual([
      ["balance.adjusted", "adjustment", "out"],
      ["balance.refunded", "refund", "out"],
      ["balance.credited", "dividend", "in"],
    ]);
  });

  test("a backlog past one batch drains oldest first across runs, each entry told once", async () => {
    const npo = await tenant();
    const ids: string[] = [];
    // BATCH + 1 entries, a minute apart, oldest first
    for (let i = 0; i <= BATCH; i++) {
      ids.push(
        await put_tx({
          npo_id: npo,
          account_other: "interest",
          bal_end: 1,
          date_created: ago((BATCH + 2 - i) * 60_000),
        })
      );
    }
    const told = async () =>
      (await rows_of(npo)).map((e) => e.data.entry_id as string);

    expect(await balance_events(db())).toHaveLength(BATCH);
    expect(await told()).toEqual(ids.slice(0, BATCH));

    expect(await balance_events(db())).toHaveLength(1);
    expect(await told()).toEqual(ids);

    expect(await balance_events(db())).toEqual([]);
    expect(await told()).toEqual(ids);
  });

  test("a backlog of marks past one batch drains oldest first across runs", async () => {
    const npo = await tenant();
    const HOUR = 60 * 60 * 1000;
    const dates: string[] = [];
    for (let i = 0; i <= BATCH; i++) {
      const date = ago((BATCH + 2 - i) * HOUR);
      dates.push(date);
      await nav_log(date, 2);
      await t.db.insert(nav_holders).values({ date, npo_id: npo, units: 1 });
    }
    const told = async () =>
      (await rows_of(npo)).map((e) => e.data.date as string);

    await balance_events(db());
    expect(await told()).toEqual(dates.slice(0, BATCH));

    await balance_events(db());
    expect(await told()).toEqual(dates);

    expect(await balance_events(db())).toEqual([]);
    expect(await told()).toEqual(dates);
  });

  test("each tenant's mark is its own units on the same day, and a tenant holding none is told none", async () => {
    const a = await tenant();
    const b = await tenant();
    const none = await tenant();
    const date = ago(2 * DAY);
    await nav_log(date, 2);
    await t.db.insert(nav_holders).values([
      { date, npo_id: a, units: 10 },
      { date, npo_id: b, units: 3 },
    ]);

    await balance_events(db());

    expect(await data_of(a)).toEqual([
      {
        type: "balance.marked",
        mark_id: `mark:${a}:${date}`,
        date,
        units: "10",
        price: "2",
        value_minor: 2000,
      },
    ]);
    expect(await data_of(b)).toEqual([
      {
        type: "balance.marked",
        mark_id: `mark:${b}:${date}`,
        date,
        units: "3",
        price: "2",
        value_minor: 600,
      },
    ]);
    expect(await data_of(none)).toEqual([]);
    // a re-run tells neither mark again
    expect(await balance_events(db())).toEqual([]);
    expect(await t.db.select().from(partner_events)).toHaveLength(2);
  });

  test("a mark told to one tenant is still owed to another that has not been told it", async () => {
    const a = await tenant();
    const b = await tenant();
    const date = ago(2 * DAY);
    await nav_log(date, 2);
    await t.db.insert(nav_holders).values({ date, npo_id: a, units: 10 });
    await balance_events(db());
    expect(await data_of(b)).toEqual([]);

    await t.db.insert(nav_holders).values({ date, npo_id: b, units: 4 });
    await balance_events(db());

    expect((await data_of(b)).map((e) => [e.units, e.value_minor])).toEqual([
      ["4", 800],
    ]);
    expect(await events_of(t.db, a)).toHaveLength(1);
  });

  test("tells nothing for a nonprofit with no tenant, an entry last changed before its tenant existed, or one past the rebuild window", async () => {
    const untold = (await seed_npo(t.db, { registration_number: "EIN-NONE" }))!
      .id;
    await put_tx({ npo_id: untold, account_other: "interest", bal_end: 1 });
    const npo = await tenant(5);
    await put_tx({
      npo_id: npo,
      account_other: "interest",
      bal_end: 1,
      date_created: ago(6 * DAY),
    });
    const old = await tenant(100);
    await put_tx({
      npo_id: old,
      account_other: "interest",
      bal_end: 1,
      date_created: ago(70 * DAY),
    });

    expect(await balance_events(db())).toEqual([]);
    expect(await t.db.select().from(partner_events)).toEqual([]);
  });

  test("tells each daily Fund price a nonprofit holds units at, and the first day it holds none", async () => {
    const npo = await tenant();
    const now = Date.now();
    const day = (d: number) => new Date(now - d * DAY).toISOString();
    const log = (date: string, price: number, is_day = true) =>
      nav_log(date, price, is_day);
    await log(day(4), 1.5);
    await t.db
      .insert(nav_holders)
      .values({ date: day(4), npo_id: npo, units: 10 });
    // an intraday log is no mark
    await log(day(3.5), 1.6, false);
    await t.db
      .insert(nav_holders)
      .values({ date: day(3.5), npo_id: npo, units: 10 });
    // the day the units are gone is still told, at zero
    await log(day(3), 1.7);
    await log(day(2), 1.8);

    await balance_events(db());

    expect(await data_of(npo)).toEqual([
      {
        type: "balance.marked",
        mark_id: `mark:${npo}:${day(4)}`,
        date: day(4),
        units: "10",
        price: "1.5",
        value_minor: 1500,
      },
      {
        type: "balance.marked",
        mark_id: `mark:${npo}:${day(3)}`,
        date: day(3),
        units: "0",
        price: "1.7",
        value_minor: 0,
      },
    ]);
    expect(await balance_events(db())).toEqual([]);
  });

  test("a mark from before the nonprofit became a tenant is not told", async () => {
    const npo = await tenant(1);
    const date = ago(2 * DAY);
    await nav_log(date, 2);
    await t.db.insert(nav_holders).values({ date, npo_id: npo, units: 1 });

    expect(await balance_events(db())).toEqual([]);
  });

  test("the run writes events under the tenant's next seqs, so the pull and the push both carry them", async () => {
    const npo = await tenant();
    await put_tx({ npo_id: npo, account_other: "interest", bal_end: 2 });
    const msgs = await balance_events(db());
    const [ev] = await rows_of(npo);
    expect(ev.seq).toBe(1);
    expect(msgs).toEqual([
      expect.objectContaining({
        id: "partner-event",
        payload: { id: ev.id },
      }),
    ]);
    const [tenant_row] = await t.db
      .select({ seq: partner_tenants.event_seq })
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, npo));
    expect(tenant_row.seq).toBe(1);
  });
});

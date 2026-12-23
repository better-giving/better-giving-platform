import { eq, sql } from "drizzle-orm";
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
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const report_error = vi.hoisted(() => vi.fn());

vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const real = test_db.current?.db;
        if (!real) throw new Error("test_db not initialized");
        return (real as any)[prop];
      },
    }
  ),
}));
vi.mock("@/errors/report", () => ({ report_error }));
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { user } = await import("$/pg/schema/auth");
const { bal_txs } = await import("$/pg/schema/bal-tx");
const { nav_holders, nav_log_positions, nav_logs } =
  await import("$/pg/schema/nav");
const { dists } = await import("$/pg/schema/dist");
const { donations } = await import("$/pg/schema/donation");
const { npos } = await import("$/pg/schema/npo");
const { payouts, settlements } = await import("$/pg/schema/payout");
const { partner_events, partner_keys, partner_payments, partner_tenants } =
  await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { bal_tx_update_status } = await import("$/pg/queries/bal-tx");
const { mint_key, revoke_key } = await import("$/partner/keys");
const { emit_payout_returned, emit_payout_settled } =
  await import("$/partner/payment-events");
const history = await import("./history");

type Db = Parameters<typeof mint_key>[0];
const as_db = (x: unknown) => x as Db;
const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  report_error.mockReset();
  await db().delete(rate_limit_windows);
  await db().delete(partner_events);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(payouts);
  await db().delete(settlements);
  await db().delete(dists);
  await db().delete(partner_payments);
  await db().delete(donations);
  await db().delete(bal_txs);
  await db().delete(nav_holders);
  await db().delete(nav_log_positions);
  await db().delete(nav_logs);
  await db().delete(npos);
  await db().delete(user);
});

const seed_two = async () => {
  const staff = (await seed_user(db(), "ada@test.com"))!;
  const mine = (await seed_npo(db(), { registration_number: "EIN-MINE" }))!;
  const theirs = (await seed_npo(db(), { registration_number: "EIN-THEM" }))!;
  const key = await mint_key(as_db(db()), {
    npo_id: mine.id,
    minted_by: staff.id,
  });
  await mint_key(as_db(db()), { npo_id: theirs.id, minted_by: staff.id });
  return {
    mine: mine.id,
    theirs: theirs.id,
    key: key.key,
    key_id: key.id,
    staff: staff.id,
  };
};

const read = (token: string | null, query = "") =>
  history.loader({
    request: new Request(`https://app.test/api/partner/v1/history${query}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
    params: {},
    context: {},
  } as never);

const day = (d: number) =>
  `2026-01-${String(d).padStart(2, "0")}T00:00:00.000Z`;

let n = 0;
const put_tx = async (tx: Partial<IBalanceTx> & { npo_id: number }) => {
  const at = tx.date_created ?? day(1);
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
  await db().insert(bal_txs).values(row);
  return row.id;
};

const nav = (date: string, price: number, holders: Record<number, number>) =>
  db().transaction(async (pg) => {
    await pg
      .insert(nav_logs)
      .values({ date, reason: "test", units: 100, price, is_day: true });
    await pg.insert(nav_log_positions).values({
      date,
      ticker: "CASH",
      qty: 100 * price,
      price: 1,
      value: 100 * price,
      price_date: date,
    });
    for (const [npo_id, units] of Object.entries(holders)) {
      await pg.insert(nav_holders).values({ date, npo_id: +npo_id, units });
    }
  });

const run = async (
  npo_id: number,
  id: string,
  a: {
    at: string;
    amount: number;
    status: string;
    back?: boolean;
    sources?: string[];
  }
) => {
  await db()
    .insert(settlements)
    .values({
      id,
      npo_id,
      date: a.at,
      amount: a.amount,
      sources: a.sources ?? [],
      status: a.status,
    });
  await db()
    .insert(payouts)
    .values({
      id: `p-${id}`,
      source_id: `dist-${id}`,
      npo_id,
      source: "donation",
      date: a.at,
      amount: a.amount,
      type: a.back ? "returned" : "settled",
      settled_id: id,
      settled_date: a.at,
    });
};

/** a savings history with an opening balance and a gap, a Fund move, a daily
 * price and a payout that settled then came back */
const seed_history = async (npo: number) => {
  const first = await put_tx({
    npo_id: npo,
    account_other: "donation",
    account_other_id: "don-1",
    bal_begin: 50,
    bal_end: 150,
    amount: 100,
    date_created: day(1),
  });
  // starts at 140, where the last ended at 150
  const second = await put_tx({
    npo_id: npo,
    account_other: "interest",
    bal_begin: 140,
    bal_end: 141.25,
    amount: 1.25,
    date_created: day(3),
  });
  const fund = await put_tx({
    npo_id: npo,
    account: "lock",
    account_other: "liq",
    account_other_id: "liq-x",
    status: "pending",
    bal_begin: 4,
    bal_end: 3.5,
    amount: 6,
    amount_units: 0.5,
    date_created: day(4),
  });
  await nav(day(5), 12, { [npo]: 3.5 });
  await run(npo, "tr_1", {
    at: day(6),
    amount: 80,
    status: "returned",
    back: true,
  });
  return { first, second, fund };
};

/** a distribution `dist_id` of a donation `donation_id` a partner site of
 * `npo_id` made */
const seed_partner_dist = async (
  npo_id: number,
  donation_id: string,
  dist_id: string
) => {
  await db().insert(donations).values({
    id: donation_id,
    upusd: 1,
    status: "settled",
    amount_base: 100,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
  });
  await db()
    .insert(partner_payments)
    .values({
      npo_id,
      gift_id: `gift-${donation_id}`,
      fingerprint: "fp",
      method: "card",
      currency: "USD",
      amount: {
        gift: 9000,
        gift_fee_cover: 500,
        contribution: 400,
        contribution_fee_cover: 100,
      },
      attribution: {
        form: { id: "form-1", name: "Spring appeal" },
        contribution_offered: true,
        deployment_origin: "https://partner.example",
      },
      donation_id,
    });
  await db()
    .insert(dists)
    .values({
      id: dist_id,
      donation_id,
      status: "settled",
      date_created: day(1),
      amount_denom: "USD",
    } as never);
};

/** two credits booked at one instant, then two debits at another, each pair
 * with ids whose text order runs against the chain */
const seed_batch = async (npo: number) => {
  const later = await put_tx({
    id: "batch-a",
    npo_id: npo,
    account_other: "donation",
    account_other_id: "don-2",
    bal_begin: 20,
    bal_end: 30,
    amount: 10,
    date_created: day(1),
  });
  const earlier = await put_tx({
    id: "batch-b",
    npo_id: npo,
    account_other: "donation",
    account_other_id: "don-1",
    bal_begin: 10,
    bal_end: 20,
    amount: 10,
    date_created: day(1),
  });
  const out = await put_tx({
    id: "debit-b",
    npo_id: npo,
    account_other: "grant",
    bal_begin: 30,
    bal_end: 25,
    amount: 5,
    date_created: day(2),
  });
  const back = await put_tx({
    id: "debit-a",
    npo_id: npo,
    account_other: "grant",
    bal_begin: 25,
    bal_end: 22,
    amount: 3,
    date_created: day(2),
  });
  return { earlier, later, out, back };
};

describe("GET /api/partner/v1/history", () => {
  test("one oldest-first stream of entries, the opening, a correction, marks and payouts", async () => {
    const { mine, theirs, key } = await seed_two();
    const { first, second, fund } = await seed_history(mine);
    await put_tx({ npo_id: theirs, account_other: "interest", bal_end: 9 });

    const res = await read(key);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.next_cursor).toBeNull();
    expect(
      body.items.map((i: { id: string; type: string; at: string }) => [
        i.id,
        i.type,
        i.at,
      ])
    ).toEqual([
      ["opening:savings", "balance.opening", day(1)],
      [`entry:${first}`, "balance.credited", day(1)],
      [`correction:${second}`, "balance.correction", day(3)],
      [`entry:${second}`, "balance.credited", day(3)],
      [`entry:${fund}`, "balance.moved", day(4)],
      [`mark:${mine}:${day(5)}`, "balance.marked", day(5)],
      ["payout:tr_1", "payout.settled", day(6)],
      ["return:ret_tr_1", "payout.returned", day(6)],
    ]);
    const data = (id: string) =>
      body.items.find((i: { id: string }) => i.id === id).data;
    expect(data("opening:savings")).toEqual({
      account: "savings",
      balance_minor: 5000,
    });
    expect(data(`correction:${second}`)).toEqual({
      account: "savings",
      amount_minor: 1000,
      direction: "out",
      before_entry_id: second,
    });
    expect(data(`entry:${fund}`)).toMatchObject({
      entry_id: fund,
      account: "investments",
      status: "pending",
      amount_minor: 600,
      units: "0.5",
      units_before: "4",
      units_after: "3.5",
    });
    expect(data(`mark:${mine}:${day(5)}`)).toEqual({
      mark_id: `mark:${mine}:${day(5)}`,
      date: day(5),
      units: "3.5",
      price: "12",
      value_minor: 4200,
    });
    expect(data("payout:tr_1")).toEqual({
      payout_id: "tr_1",
      amount: 8000,
      currency: "USD",
      settled_at: day(6),
      payment_ids: [],
      arrived_amount: null,
      arrived_currency: null,
      fee: null,
    });
    expect(data("return:ret_tr_1")).toEqual({
      return_id: "ret_tr_1",
      payout_id: "tr_1",
      amount: 8000,
      currency: "USD",
      returned_at: null,
    });
  });

  test("pages walk the same stream, with no item twice and none skipped", async () => {
    const { mine, key } = await seed_two();
    await seed_history(mine);
    const whole = (await (await read(key)).json()).items.map(
      (i: { id: string }) => i.id
    );

    const walked: string[] = [];
    let cursor: string | null = null;
    for (let pages = 0; pages < 10; pages++) {
      const q: string = cursor ? `?limit=3&cursor=${cursor}` : "?limit=3";
      const body = await (await read(key, q)).json();
      walked.push(...body.items.map((i: { id: string }) => i.id));
      cursor = body.next_cursor;
      if (!cursor) break;
    }
    expect(walked).toEqual(whole);
    expect(walked).toHaveLength(8);
  });

  test("a payout the site was told of reads and is dated as it was told", async () => {
    const { mine, key } = await seed_two();
    await run(mine, "tr_2", { at: day(7), amount: 30, status: "paid" });
    await emit_payout_settled(as_db(db()), {
      npo_id: mine,
      payout_id: "tr_2",
      amount_usd: 30,
      settled_at: "2026-01-07T01:02:03.000Z",
      sources: [],
    });

    const body = await (await read(key)).json();

    expect(body.items).toEqual([
      {
        id: "payout:tr_2",
        type: "payout.settled",
        at: "2026-01-07T01:02:03.000Z",
        data: {
          payout_id: "tr_2",
          amount: 3000,
          currency: "USD",
          settled_at: "2026-01-07T01:02:03.000Z",
          payment_ids: [],
          arrived_amount: null,
          arrived_currency: null,
          fee: null,
        },
      },
    ]);
  });

  test.each([
    ["told", true],
    ["not yet told", false],
  ])(
    "a payout %s reads what was sent to the bank and the fee",
    async (_, tell) => {
      const { mine, key } = await seed_two();
      await run(mine, "tr_3", { at: day(7), amount: 100, status: "paid" });
      await db()
        .update(settlements)
        .set({ arrived_minor: 9142, arrived_currency: "EUR", fee_minor: 113 })
        .where(eq(settlements.id, "tr_3"));
      if (tell) {
        await emit_payout_settled(as_db(db()), {
          npo_id: mine,
          payout_id: "tr_3",
          amount_usd: 100,
          settled_at: day(7),
          sources: [],
        });
      }

      const body = await (await read(key)).json();

      expect(body.items).toEqual([
        {
          id: "payout:tr_3",
          type: "payout.settled",
          at: day(7),
          data: {
            payout_id: "tr_3",
            amount: 10_000,
            currency: "USD",
            settled_at: day(7),
            payment_ids: [],
            arrived_amount: 9142,
            arrived_currency: "EUR",
            fee: 113,
          },
        },
      ]);
    }
  );

  test("an event recorded without the provider's figures reads them as null", async () => {
    const { mine, key } = await seed_two();
    await run(mine, "tr_4", { at: day(7), amount: 100, status: "paid" });
    await emit_payout_settled(as_db(db()), {
      npo_id: mine,
      payout_id: "tr_4",
      amount_usd: 100,
      settled_at: day(7),
      sources: [],
    });
    await db().execute(
      sql`update partner_events set data = data - 'arrived_amount' - 'arrived_currency' - 'fee'`
    );

    const body = await (await read(key)).json();

    expect(body.items[0].data).toMatchObject({
      payout_id: "tr_4",
      arrived_amount: null,
      arrived_currency: null,
      fee: null,
    });
  });

  test("a run stored as delivered before Wise's states were kept reads as settled, by its run's date when no payout carries a day", async () => {
    const { mine, key } = await seed_two();
    await run(mine, "tr_old", { at: day(2), amount: 12, status: "settled" });
    // a run with no payout linked, as some early runs were stored
    await db()
      .insert(settlements)
      .values({
        id: "tr_bare",
        npo_id: mine,
        date: day(3),
        amount: 6.22,
        sources: [],
        status: "settled",
      });

    const body = await (await read(key)).json();

    expect(
      body.items.map(
        (i: {
          id: string;
          type: string;
          at: string;
          data: { amount: number };
        }) => [i.id, i.type, i.at, i.data.amount]
      )
    ).toEqual([
      ["payout:tr_old", "payout.settled", day(2), 1200],
      ["payout:tr_bare", "payout.settled", day(3), 622],
    ]);
  });

  test("a payout not yet told names its own run's partner payments, in id order, and no other nonprofit's", async () => {
    const { mine, theirs, key } = await seed_two();
    // z goes in and is sourced before b, so only id order puts b first
    await seed_partner_dist(mine, "don-z", "src-1");
    await seed_partner_dist(mine, "don-b", "src-2");
    await seed_partner_dist(mine, "don-m", "src-3");
    // a donation is one nonprofit's, so a run of mine pointing at theirs
    // is the nearest a payout comes to another tenant's payment
    await seed_partner_dist(theirs, "don-t", "src-4");
    await run(mine, "tr_x", {
      at: day(6),
      amount: 40,
      status: "paid",
      sources: ["src-1", "src-2"],
    });
    await run(mine, "tr_y", {
      at: day(7),
      amount: 25,
      status: "paid",
      sources: ["src-3", "src-4"],
    });

    const body = await (await read(key)).json();

    expect(
      body.items.map((i: { id: string; data: { payment_ids: string[] } }) => [
        i.id,
        i.data.payment_ids,
      ])
    ).toEqual([
      ["payout:tr_x", ["don-b", "don-z"]],
      ["payout:tr_y", ["don-m"]],
    ]);
  });

  test("another nonprofit's marks, payouts and entries never reach this key's history", async () => {
    const { mine, theirs, key } = await seed_two();
    await seed_history(mine);
    const ids_before = (await (await read(key)).json()).items;

    // theirs holds units on a day mine holds none, and on the day mine does
    await nav(day(2), 7, { [theirs]: 2 });
    await db()
      .insert(nav_holders)
      .values({ date: day(5), npo_id: theirs, units: 9 });
    await run(theirs, "tr_theirs", {
      at: day(6),
      amount: 55,
      status: "returned",
      back: true,
    });
    await emit_payout_settled(as_db(db()), {
      npo_id: theirs,
      payout_id: "tr_theirs",
      amount_usd: 55,
      settled_at: day(6),
      sources: [],
    });
    await put_tx({
      npo_id: theirs,
      account_other: "interest",
      bal_begin: 3,
      bal_end: 4,
      amount: 1,
      date_created: day(2),
    });

    expect((await (await read(key)).json()).items).toEqual(ids_before);
  });

  test("a cancelled savings entry is listed but never starts or ends a balance chain", async () => {
    const { mine, key } = await seed_two();
    const a = await put_tx({
      npo_id: mine,
      account_other: "donation",
      account_other_id: "don-a",
      bal_begin: 10,
      bal_end: 20,
      amount: 10,
      date_created: day(1),
    });
    // would read as a gap on both sides if the chain counted it
    const dropped = await put_tx({
      npo_id: mine,
      account_other: "donation",
      account_other_id: "don-c",
      status: "cancelled",
      bal_begin: 99,
      bal_end: 99,
      amount: 5,
      date_created: day(2),
    });
    const b = await put_tx({
      npo_id: mine,
      account_other: "interest",
      bal_begin: 20,
      bal_end: 30,
      amount: 10,
      date_created: day(3),
    });

    const body = await (await read(key)).json();

    expect(
      body.items.map((i: { id: string; data: { status?: string } }) => [
        i.id,
        i.data.status,
      ])
    ).toEqual([
      ["opening:savings", undefined],
      [`entry:${a}`, "final"],
      [`entry:${dropped}`, "cancelled"],
      [`entry:${b}`, "final"],
    ]);
  });

  test("savings entries booked at one instant chain by balance, so a sound batch shows no correction", async () => {
    const { mine, key } = await seed_two();
    const { earlier, later, out, back } = await seed_batch(mine);

    const body = await (await read(key)).json();
    const items = body.items.map((i: { id: string }) => i.id);

    expect(items.filter((id: string) => id.startsWith("correction:"))).toEqual(
      []
    );
    expect(items).toEqual([
      "opening:savings",
      `entry:${earlier}`,
      `entry:${later}`,
      `entry:${out}`,
      `entry:${back}`,
    ]);
    expect(
      body.items.find((i: { id: string }) => i.id === "opening:savings")?.data
    ).toMatchObject({ balance_minor: 1000 });
  });

  test("pages walk a same-instant batch in chain order", async () => {
    const { mine, key } = await seed_two();
    const { earlier, later, out, back } = await seed_batch(mine);
    const whole = (await (await read(key)).json()).items.map(
      (i: { id: string }) => i.id
    );

    const walked: string[] = [];
    let cursor: string | null = null;
    for (let pages = 0; pages < 10; pages++) {
      const q: string = cursor ? `?limit=1&cursor=${cursor}` : "?limit=1";
      const body = await (await read(key, q)).json();
      walked.push(...body.items.map((i: { id: string }) => i.id));
      cursor = body.next_cursor;
      if (!cursor) break;
    }
    expect(walked).toEqual(whole);
    expect(walked).toEqual([
      "opening:savings",
      `entry:${earlier}`,
      `entry:${later}`,
      `entry:${out}`,
      `entry:${back}`,
    ]);
  });

  test("a savings entry cancelled between page reads skips no entry of a same-instant batch", async () => {
    const { mine, key } = await seed_two();
    const pending = await put_tx({
      npo_id: mine,
      account_other: "grant",
      bal_begin: 0,
      bal_end: 10,
      amount: 10,
      status: "pending",
      date_created: "2025-12-31T00:00:00.000Z",
    });
    const { earlier, later, out, back } = await seed_batch(mine);

    const walked: string[] = [];
    let cursor: string | null = null;
    for (let pages = 0; pages < 10; pages++) {
      const q: string = cursor ? `?limit=1&cursor=${cursor}` : "?limit=1";
      const body = await (await read(key, q)).json();
      walked.push(...body.items.map((i: { id: string }) => i.id));
      cursor = body.next_cursor;
      if (!cursor) break;
      if (walked.at(-1) === `entry:${earlier}`) {
        expect(
          await bal_tx_update_status(as_db(db()), pending, "cancelled")
        ).not.toBeNull();
      }
    }

    expect(walked.filter((id) => id.startsWith("entry:"))).toEqual([
      `entry:${pending}`,
      `entry:${earlier}`,
      `entry:${later}`,
      `entry:${out}`,
      `entry:${back}`,
    ]);
  });

  test("no opening balance is told when the first savings entry starts from zero", async () => {
    const { mine, key } = await seed_two();
    const first = await put_tx({
      npo_id: mine,
      account_other: "donation",
      account_other_id: "don-z",
      bal_begin: 0,
      bal_end: 5,
      amount: 5,
      date_created: day(1),
    });

    const body = await (await read(key)).json();

    expect(body.items.map((i: { id: string }) => i.id)).toEqual([
      `entry:${first}`,
    ]);
  });

  test("a payout return the site was told of reads as it was told", async () => {
    const { mine, key } = await seed_two();
    await run(mine, "tr_3", {
      at: day(8),
      amount: 40,
      status: "returned",
      back: true,
    });
    await emit_payout_settled(as_db(db()), {
      npo_id: mine,
      payout_id: "tr_3",
      amount_usd: 40,
      settled_at: day(8),
      sources: [],
    });
    await emit_payout_returned(as_db(db()), {
      npo_id: mine,
      payout_id: "tr_3",
      return_id: "ret_tr_3",
      amount_usd: 25,
      returned_at: "2026-01-09T01:02:03.000Z",
    });

    const body = await (await read(key)).json();

    expect(
      body.items.find((i: { id: string }) => i.id === "return:ret_tr_3").data
    ).toEqual({
      return_id: "ret_tr_3",
      payout_id: "tr_3",
      amount: 2500,
      currency: "USD",
      returned_at: "2026-01-09T01:02:03.000Z",
    });
  });

  test("a returned run whose payouts were all re-sent keeps its told settle and return, and one whose return was never told drops both", async () => {
    const { mine, key } = await seed_two();
    const resend = () =>
      db()
        .update(payouts)
        .set({ type: "pending", settled_id: null, settled_date: null })
        .where(eq(payouts.npo_id, mine));
    // Wise sent the run later on the day it was made, so the time it was told
    // settled differs from the run's own date
    const sent = "2026-01-08T06:00:00.000Z";
    await run(mine, "tr_5", {
      at: day(8),
      amount: 40,
      status: "returned",
      back: true,
    });
    await db()
      .update(payouts)
      .set({ settled_date: sent })
      .where(eq(payouts.settled_id, "tr_5"));
    await emit_payout_settled(as_db(db()), {
      npo_id: mine,
      payout_id: "tr_5",
      amount_usd: 40,
      settled_at: sent,
      sources: [],
    });
    await emit_payout_returned(as_db(db()), {
      npo_id: mine,
      payout_id: "tr_5",
      return_id: "ret_tr_5",
      amount_usd: 40,
      returned_at: "2026-01-09T01:02:03.000Z",
    });
    const before = (await (await read(key)).json()).items;
    expect(before.map((i: { id: string; at: string }) => [i.id, i.at])).toEqual(
      [
        ["payout:tr_5", sent],
        ["return:ret_tr_5", sent],
      ]
    );

    await resend();
    expect((await (await read(key)).json()).items).toEqual(before);

    // settled was told, then the run came back and was re-sent before its
    // return was told: the settle alone would count money that came back, so
    // neither is listed
    await run(mine, "tr_6", {
      at: day(10),
      amount: 25,
      status: "returned",
      back: true,
    });
    await emit_payout_settled(as_db(db()), {
      npo_id: mine,
      payout_id: "tr_6",
      amount_usd: 25,
      settled_at: day(10),
      sources: [],
    });
    expect(
      (await (await read(key)).json()).items.map((i: { id: string }) => i.id)
    ).toContain("payout:tr_6");
    await resend();
    const after = (await (await read(key)).json()).items;
    expect(after.map((i: { id: string }) => i.id)).toEqual([
      "payout:tr_5",
      "return:ret_tr_5",
    ]);
  });

  test("an empty history is one empty page", async () => {
    const { key } = await seed_two();
    expect(await (await read(key)).json()).toEqual({
      items: [],
      next_cursor: null,
    });
  });

  test("no key, a made-up key or a revoked key is 401; a bad limit or cursor is 400", async () => {
    const { key, key_id, mine, staff } = await seed_two();
    const cursor_with = (o: { o?: unknown }) =>
      `?cursor=${btoa(
        JSON.stringify({
          k: "2026-01-01T00:00:00.000000Z",
          r: 1,
          id: "x",
          ...o,
        })
      )
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "")}`;
    expect((await read(null)).status).toBe(401);
    expect((await read("nope")).status).toBe(401);
    for (const q of [
      "?limit=0",
      "?limit=101",
      "?limit=abc",
      "?cursor=***",
      "?cursor=bm90LWpzb24",
      `?cursor=${btoa(JSON.stringify({ k: "2026-01-01", r: 0, id: "x" }))}`,
      // a real instant, rank and id: only the place at that instant is wrong
      cursor_with({}),
      cursor_with({ o: -1 }),
      cursor_with({ o: 1.5 }),
      cursor_with({ o: "1" }),
    ]) {
      const res = await read(key, q);
      expect(res.status, q).toBe(400);
    }

    await revoke_key(as_db(db()), {
      id: key_id,
      npo_id: mine,
      revoked_by: staff,
    });
    expect((await read(key)).status).toBe(401);
  });
});

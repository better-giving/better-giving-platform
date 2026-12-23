import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo } from "#/__tests__/fixtures/funds";
import {
  seed_hosted_member,
  site_get,
} from "#/__tests__/fixtures/partner-dashboard";
import { doc_args } from "#/__tests__/fixtures/route-args";
import { encode_date_cursor } from "../../pg/queries/helpers";
import type { TestDb } from "../../pg/test-utils/pglite";

const t = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("../../pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
vi.mock("#/errors/report", () => ({
  report_error: vi.fn(),
  report_degraded: vi.fn(),
  report_degraded_null: vi.fn(() => null),
}));
vi.mock("../../kit/queue", () => ({ schedule: vi.fn(async () => {}) }));
vi.mock("#/.server/auth", () => ({
  get_session: async () => ({ user: { id: "u-staff", role: "admin" } }),
  to_auth: vi.fn(),
}));

const { create_test_db } = await import("../../pg/test-utils/pglite");
const { banking_apps } = await import("../../pg/schema/banking");
const { bal_txs } = await import("../../pg/schema/bal-tx");
const { hosted_sites } = await import("../../pg/schema/hosted-sites");
const { nav_holders, nav_log_positions, nav_logs } =
  await import("../../pg/schema/nav");
const { npos } = await import("../../pg/schema/npo");
const { partner_members } = await import("../../pg/schema/partner");
const { payouts, settlements } = await import("../../pg/schema/payout");
const { rate_limit_windows } = await import("../../pg/schema/rate-limit");
const dashboard = await import("./dashboard");
const savings = await import("./dashboard.savings");
const investments = await import("./dashboard.investments");
const own_metrics = await import("#/routes/api.npo.$id.sf-metrics");

const db = () => t.current!.db;

beforeAll(async () => {
  t.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.current?.client.close();
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-25T10:00:00.000Z"));
  for (const tb of [
    rate_limit_windows,
    partner_members,
    hosted_sites,
    bal_txs,
    nav_holders,
    nav_log_positions,
    nav_logs,
    payouts,
    settlements,
    banking_apps,
    npos,
  ])
    await db().delete(tb);
});
afterEach(() => {
  vi.useRealTimers();
});

/** a hosted nonprofit whose site's member has money access */
const hosted = async (over: Parameters<typeof seed_npo>[1] = {}) => {
  const npo = (await seed_npo(db(), { name: "Bright Path Trust", ...over }))!;
  await seed_hosted_member(db(), npo.id);
  return npo.id;
};

const json = async (r: unknown) => {
  const res = r as Response;
  return {
    status: res.status,
    cc: res.headers.get("cache-control"),
    body: await res.json(),
  };
};

const payout = (
  npo_id: number,
  i: number,
  o: Partial<typeof payouts.$inferInsert> = {}
) =>
  db()
    .insert(payouts)
    .values({
      id: `p-${npo_id}-${i}`,
      source_id: `dist-source-${i}`,
      npo_id,
      source: "donation",
      date: `2026-10-${String(10 + i).padStart(2, "0")}T00:00:00.000Z`,
      amount: 10.5 + i,
      type: "pending",
      ...o,
    });

const settlement = (
  npo_id: number,
  i: number,
  o: Partial<typeof settlements.$inferInsert> = {}
) =>
  db()
    .insert(settlements)
    .values({
      id: `s-${npo_id}-${i}`,
      other_id: `wise-${i}`,
      npo_id,
      date: `2026-09-${String(10 + i).padStart(2, "0")}T00:00:00.000Z`,
      amount: 200.25 + i,
      status: "outgoing_payment_sent",
      ...o,
    });

const tx = (
  npo_id: number,
  i: number,
  account: "liq" | "lock",
  o: Partial<typeof bal_txs.$inferInsert> = {}
) =>
  db()
    .insert(bal_txs)
    .values({
      id: `tx-${account}-${i}`,
      date_created: `2026-08-${String(10 + i).padStart(2, "0")}T00:00:00.000Z`,
      date_updated: `2026-08-${String(10 + i).padStart(2, "0")}T06:00:00.000Z`,
      npo_id,
      account,
      bal_begin: 100,
      bal_end: 125.5,
      amount: 25.5,
      amount_units: 25.5,
      status: "final",
      account_other_id: `don-${i}-abcdef`,
      account_other: "donation",
      ...o,
    });

describe("GET /dashboard", () => {
  test("balances and minimum in minor units, the three latest payouts and grants, no-store", async () => {
    const id = await hosted({
      cash: 1234.56,
      liq: 50.1,
      lock_units: 2,
      payout_minimum: 75,
    });
    await db().transaction(async (pg) => {
      const date = "2026-11-01T00:00:00.000Z";
      await pg.insert(nav_logs).values({
        date,
        reason: "seed",
        units: 100,
        price: 10,
        price_updated: date,
      });
      await pg.insert(nav_log_positions).values({
        date,
        ticker: "CASH",
        qty: 1000,
        price: 1,
        value: 1000,
        price_date: date,
      });
    });
    for (const i of [1, 2, 3, 4]) await payout(id, i);
    for (const i of [1, 2, 3, 4]) await settlement(id, i);
    await db().insert(banking_apps).values({
      id: "bank-1",
      npo_id: id,
      status: "default",
      bank_summary: "Chase ****1234",
    });

    const r = await json(await dashboard.loader(site_get(id, "/dashboard")));

    expect(r.status).toBe(200);
    expect(r.cc).toBe("no-store");
    expect(r.body).toMatchObject({
      as_of: "2026-11-25T10:00:00.000Z",
      currency: "USD",
      balances: {
        grants_minor: 123456,
        savings_minor: 5010,
        investments_minor: 2000,
      },
      payout_minimum_minor: 7500,
      next_payout_date: expect.stringMatching(/^2026-1[12]-\d\dT/),
      bank_pending: false,
      returned: null,
      bounced: null,
      hold: null,
    });
    expect(r.body.recent_payouts).toEqual([
      {
        id: `p-${id}-4`,
        date: "2026-10-14T00:00:00.000Z",
        amount_minor: 1450,
        source: "donation",
        reference: expect.stringMatching(/-4$/),
        status: "pending",
      },
      expect.objectContaining({ id: `p-${id}-3`, amount_minor: 1350 }),
      expect.objectContaining({ id: `p-${id}-2` }),
    ]);
    expect(r.body.recent_payouts[0].reference).not.toContain("dist-source");
    expect(r.body.recent_grants.map((g: { id: string }) => g.id)).toEqual([
      `s-${id}-4`,
      `s-${id}-3`,
      `s-${id}-2`,
    ]);
    expect(r.body.recent_grants[0]).toMatchObject({
      amount_minor: 20425,
      charged_back: false,
    });
    expect(r.body.payout_to).toEqual({
      kind: "bank",
      summary: "Chase ****1234",
    });
    // never set, the split reads as the default: all of it to grants
    expect(r.body.allocation).toEqual({
      grants_pct: 100,
      savings_pct: 0,
      investments_pct: 0,
    });
  });

  test("a stored split reads under the api's names: cash as grants, liq as savings, lock as investments", async () => {
    const id = await hosted({ allocation: { cash: 10, liq: 25, lock: 65 } });

    const r = await json(await dashboard.loader(site_get(id, "/dashboard")));

    expect(r.status).toBe(200);
    expect(r.body.allocation).toEqual({
      grants_pct: 10,
      savings_pct: 25,
      investments_pct: 65,
    });
  });

  test("a stored split that settlement can't use reads as the default it falls back to", async () => {
    // written before the page's rules: settlement splits by the default instead
    const id = await hosted({ allocation: { cash: 70, liq: 70, lock: 0 } });

    const r = await json(await dashboard.loader(site_get(id, "/dashboard")));

    expect(r.body.allocation).toEqual({
      grants_pct: 100,
      savings_pct: 0,
      investments_pct: 0,
    });
  });

  test("a returned transfer shows as returned payouts and the dashboard's hold", async () => {
    const id = await hosted();
    await db().insert(banking_apps).values({
      id: "old",
      npo_id: id,
      status: "default",
      date_created: "2026-06-01T00:00:00.000Z",
      updated_at: "2026-11-10T00:00:00.000Z",
    });
    await settlement(id, 1, {
      status: "returned",
      recipient_id: "old",
      date: "2026-11-01T00:00:00.000Z",
      amount: 100,
    });
    await payout(id, 1, {
      type: "returned",
      amount: 100,
      date: "2026-10-01T00:00:00.000Z",
      settled_id: `s-${id}-1`,
      settled_date: "2026-11-01T00:00:00.000Z",
    });

    const r = await json(await dashboard.loader(site_get(id, "/dashboard")));

    expect(r.body.returned).toEqual({
      count: 1,
      total_minor: 10000,
      latest_date: "2026-10-01T00:00:00.000Z",
    });
    expect(r.body.hold).toEqual({ kind: "returned" });
  });

  test("a member without money access gets 403 and no figures", async () => {
    const npo = (await seed_npo(db(), { cash: 99 }))!;
    await seed_hosted_member(db(), npo.id, {
      members: [{ email: "pat@example.org", money: false }],
    });

    const r = await json(
      await dashboard.loader(site_get(npo.id, "/dashboard"))
    );

    expect(r.status).toBe(403);
    expect(r.body.code).toBe("member_forbidden");
    expect(r.body).not.toHaveProperty("balances");
  });

  test("a write to it is 404", async () => {
    const id = await hosted();
    const r = await json(await dashboard.action(site_get(id, "/dashboard")));
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("not_found");
  });
});

describe("GET /dashboard/savings", () => {
  test("the balance, the transactions a page at a time, and the deposit memo", async () => {
    const id = await hosted({ liq: 321.09 });
    for (const i of [1, 2, 3]) await tx(id, i, "liq");
    await tx(id, 9, "lock");

    const first = await json(
      await savings.loader(site_get(id, "/dashboard/savings?limit=2"))
    );

    expect(first.status).toBe(200);
    expect(first.cc).toBe("no-store");
    expect(first.body.balance_minor).toBe(32109);
    expect(first.body.transactions).toEqual([
      {
        id: "tx-liq-3",
        date: "2026-08-13T06:00:00.000Z",
        status: "final",
        account: "savings",
        kind: "donation",
        other: null,
        direction: "in",
        amount_minor: 2550,
        reference: expect.stringMatching(/cdef$/),
      },
      expect.objectContaining({ id: "tx-liq-2" }),
    ]);
    expect(first.body.deposit).toEqual({
      memo: `BRIGHT_PATH_TRUST+${id}+S`,
      bank: expect.objectContaining({
        account_name: "Better Giving",
        routing_number: expect.any(String),
      }),
    });
    expect(first.body.next_cursor).toEqual(expect.any(String));

    const second = await json(
      await savings.loader(
        site_get(
          id,
          `/dashboard/savings?limit=2&cursor=${first.body.next_cursor}`
        )
      )
    );
    expect(second.body.transactions.map((x: { id: string }) => x.id)).toEqual([
      "tx-liq-1",
    ]);
    expect(second.body.next_cursor).toBeNull();
  });

  test.each([
    ["limit=0", "limit"],
    ["limit=51", "limit"],
    ["limit=abc", "limit"],
    ["cursor=not!base64", "cursor"],
    [`cursor=${encode_date_cursor("yesterday")}`, "cursor"],
    [`cursor=${encode_date_cursor("2026-02-30T00:00:00.000Z")}`, "cursor"],
  ])("%s is 400 naming %s", async (qs, path) => {
    const id = await hosted();
    const r = await json(
      await savings.loader(site_get(id, `/dashboard/savings?${qs}`))
    );
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("invalid_request");
    expect(r.body.errors).toEqual([{ path, message: expect.any(String) }]);
  });
});

describe("GET /dashboard/investments", () => {
  test("the balance at today's unit price and the fund's mix in percent", async () => {
    const id = await hosted({ lock_units: 3 });
    await db().transaction(async (pg) => {
      const date = "2026-11-01T00:00:00.000Z";
      await pg.insert(nav_logs).values({
        date,
        reason: "seed",
        units: 100,
        price: 10,
        price_updated: date,
      });
      await pg.insert(nav_log_positions).values([
        {
          date,
          ticker: "CASH",
          qty: 250,
          price: 1,
          value: 250,
          price_date: date,
        },
        {
          date,
          ticker: "IVV",
          qty: 7.5,
          price: 100,
          value: 750,
          price_date: date,
        },
      ]);
    });
    await tx(id, 1, "lock", {
      account_other: "liq",
      account_other_id: "tx-liq-77",
      bal_begin: 0,
      bal_end: 2,
    });

    const r = await json(
      await investments.loader(site_get(id, "/dashboard/investments"))
    );

    expect(r.status).toBe(200);
    expect(r.body.balance_minor).toBe(3000);
    expect(r.body.fund).toEqual({
      composition: [
        { category: "equities", pct: 75 },
        { category: "cash", pct: 25 },
      ],
    });
    expect(r.body.transactions).toEqual([
      expect.objectContaining({
        id: "tx-lock-1",
        account: "investments",
        kind: "transfer",
        other: "savings",
        direction: "in",
      }),
    ]);
    expect(r.body.next_cursor).toBeNull();
    expect(r.body.deposit.memo).toBe(`BRIGHT_PATH_TRUST+${id}+I`);
  });

  /** the fund's log at `price`, with the units each nonprofit held */
  const nav_log = (
    day: string,
    price: number,
    held: Record<number, number>,
    is_week = true
  ) =>
    db().transaction(async (pg) => {
      const date = `${day}T00:00:00.000Z`;
      await pg
        .insert(nav_logs)
        .values({ date, reason: "seed", units: 100, price, is_week });
      await pg.insert(nav_log_positions).values({
        date,
        ticker: "CASH",
        qty: 100 * price,
        price: 1,
        value: 100 * price,
        price_date: date,
      });
      const rows = Object.entries(held).map(([npo_id, units]) => ({
        date,
        npo_id: Number(npo_id),
        units,
      }));
      if (rows.length) await pg.insert(nav_holders).values(rows);
    });

  /** better.giving's own answer and the hosted site's, for one nonprofit */
  const both_reads = async (id: number) => {
    const own = await json(
      await own_metrics.loader({
        ...doc_args(new Request(`https://bg.test/api/npo/${id}/sf-metrics`)),
        params: { id: String(id) },
      } as never)
    );
    const partner = await json(
      await investments.loader(site_get(id, "/dashboard/investments"))
    );
    return { own: own.body, partner: partner.body.performance };
  };

  const day = (d: string) => `${d}T00:00:00.000Z`;

  test("the return and chart better.giving shows, amounts in minor units", async () => {
    const id = await hosted();
    const other = (await seed_npo(db(), { registration_number: "EIN-OTHER" }))!
      .id;
    await nav_log("2026-11-09", 10, { [id]: 10, [other]: 40 });
    await nav_log("2026-11-16", 11, { [id]: 10, [other]: 40 });
    await nav_log("2026-11-23", 12, { [id]: 15, [other]: 40 });
    await nav_log("2026-11-25", 12.5, { [id]: 15, [other]: 40 }, false);

    const { own, partner } = await both_reads(id);

    // 100 held at the start, then 5 units bought at 12
    expect(own).toEqual({
      total_return: 0.171875,
      points: [
        { date: day("2026-11-16"), perf: 110, invested: 100 },
        { date: day("2026-11-23"), perf: 180, invested: 160 },
        { date: day("2026-11-25"), perf: 187.5, invested: 160 },
      ],
    });
    expect(partner).toEqual({
      total_return: 0.171875,
      points: [
        {
          date: day("2026-11-16"),
          value_minor: 11000,
          invested_minor: 10000,
        },
        {
          date: day("2026-11-23"),
          value_minor: 18000,
          invested_minor: 16000,
        },
        {
          date: day("2026-11-25"),
          value_minor: 18750,
          invested_minor: 16000,
        },
      ],
    });
  });

  test("no return and no chart for a nonprofit that never invested", async () => {
    const id = await hosted();
    await nav_log("2026-11-16", 10, {});
    await nav_log("2026-11-23", 11, {});
    await nav_log("2026-11-25", 12, {}, false);

    const { own, partner } = await both_reads(id);

    expect(own).toEqual({
      total_return: 0,
      points: [
        { date: day("2026-11-23"), perf: 0, invested: 0 },
        { date: day("2026-11-25"), perf: null, invested: 0 },
      ],
    });
    expect(partner).toEqual({ total_return: null, points: [] });
  });

  test("a nonprofit that first invested during the period has a return of 0 until the price moves", async () => {
    const id = await hosted();
    await nav_log("2026-11-16", 10, {});
    await nav_log("2026-11-23", 11, {});
    await nav_log("2026-11-25", 12, { [id]: 10 }, false);

    const { own, partner } = await both_reads(id);

    expect(own.total_return).toBe(0);
    expect(partner).toEqual({
      total_return: 0,
      points: [
        { date: day("2026-11-23"), value_minor: 0, invested_minor: 0 },
        { date: day("2026-11-25"), value_minor: 12000, invested_minor: 12000 },
      ],
    });
  });

  // a withdrawal takes whole cents, so 90.00 leaves 0.0008 of 10.0008 units
  test.each([
    { left: "a zero-unit row", from: 10, to: 0, own_return: -1, last: 0 },
    { left: "no row", from: 10, to: null, own_return: null, last: 0 },
    {
      left: "under a cent",
      from: 10.0008,
      to: 0.0008,
      own_return: expect.closeTo(-0.99928, 5),
      last: 1,
    },
  ])(
    "cashing out leaves $left: the chart stays and there is no return",
    async (c) => {
      const id = await hosted();
      await nav_log("2026-11-16", 10, { [id]: c.from });
      await nav_log("2026-11-23", 8, { [id]: c.from });
      await nav_log(
        "2026-11-25",
        9,
        c.to === null ? {} : { [id]: c.to },
        false
      );

      const { own, partner } = await both_reads(id);

      expect(own).toMatchObject({ total_return: c.own_return });
      expect(partner.total_return).toBeNull();
      expect(partner.points).toHaveLength(2);
      expect(partner.points[1].value_minor).toBe(c.last);
    }
  );

  test("no chart when all the nonprofit has is a leftover under a cent", async () => {
    const id = await hosted();
    await nav_log("2026-11-23", 9, { [id]: 0.0008 });
    await nav_log("2026-11-25", 9, { [id]: 0.0008 }, false);

    const { partner } = await both_reads(id);

    expect(partner).toEqual({ total_return: null, points: [] });
  });

  test("no return once withdrawals pass what was invested", async () => {
    const id = await hosted();
    await nav_log("2026-11-16", 10, { [id]: 10 });
    await nav_log("2026-11-25", 30, { [id]: 5 }, false);

    const { own, partner } = await both_reads(id);

    expect(own.total_return).toBe(0);
    expect(partner).toEqual({
      total_return: null,
      points: [
        { date: day("2026-11-25"), value_minor: 15000, invested_minor: -5000 },
      ],
    });
  });
});

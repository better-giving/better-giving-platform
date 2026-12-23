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
import { seed_npo } from "$/__tests__/fixtures/funds";
import { doc_args } from "$/__tests__/fixtures/route-args";
import type { TestDb } from "$/pg/test-utils/pglite";
import {
  seed_hosted_member,
  site_get,
} from "../../../../partner-api/src/__tests__/fixtures/partner-dashboard";

const t = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
vi.mock("@/errors/report", () => ({
  report_error: vi.fn(),
  report_degraded: vi.fn(),
  report_degraded_null: vi.fn(() => null),
}));
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));
vi.mock("#/.server/auth", () => ({
  get_session: async () => ({ user: { id: "u-staff", role: "admin" } }),
  to_auth: vi.fn(),
}));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { banking_apps } = await import("$/pg/schema/banking");
const { bal_txs } = await import("$/pg/schema/bal-tx");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { nav_holders, nav_log_positions, nav_logs } =
  await import("$/pg/schema/nav");
const { npos } = await import("$/pg/schema/npo");
const { partner_members } = await import("$/pg/schema/partner");
const { payouts, settlements } = await import("$/pg/schema/payout");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const investments =
  await import("../../../../partner-api/src/routes/dashboard.investments");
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

describe("GET /dashboard/investments performance", () => {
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

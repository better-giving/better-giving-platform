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
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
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
vi.mock("#/errors/report", () => ({ report_error }));
// the first read writes `availability.changed` and pushes it
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { partner_keys, partner_tenants } = await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { mint_key, revoke_key } = await import("$/partner/keys");
const { loader } = await import("./api.partner.v1.balance");
const { loader: dashboard_loader } = await import("./admin.$id.dashboard/api");
const { admin_ctx } = await import("#/.server/auth");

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
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-25T10:00:20.000Z"));
  report_error.mockReset();
  await db().delete(rate_limit_windows);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(npos);
  await db().delete(user);
});

afterEach(() => {
  vi.useRealTimers();
});

const seed = async (over: Parameters<typeof seed_npo>[1] = {}) => {
  const staff = (await seed_user(db(), "ada@test.com"))!;
  const npo = (await seed_npo(db(), {
    registration_number: "EIN-MINE",
    ...over,
  }))!;
  const key = await mint_key(as_db(db()), {
    npo_id: npo.id,
    minted_by: staff.id,
  });
  return { staff, npo, key };
};

const get = (token: string | null) =>
  loader({
    request: new Request("https://app.test/api/partner/v1/balance", {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
    params: {},
    context: {},
  } as never);

const dashboard = (id: number) =>
  dashboard_loader({
    request: new Request("https://app.test/"),
    params: { id: `${id}` },
    context: { get: (k: unknown) => (k === admin_ctx ? id : undefined) },
  } as never);

describe("GET /api/partner/v1/balance", () => {
  test("a due payout matches the dashboard's figures", async () => {
    const { npo, key } = await seed({
      cash: 120.5,
      liq: 33.25,
      payout_minimum: 100,
    });
    const res = await get(key.key);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    const d = await dashboard(npo.id);
    expect(body).toEqual({
      currency: "USD",
      as_of: "2026-11-25T10:00:20.000Z",
      available_minor: Math.round(d.bal_cash * 100),
      pending_minor: 0,
      savings_minor: Math.round(d.bal_liq * 100),
      investments_minor: Math.round(d.bal_lock * 100),
      next_payout: { date: d.next_payout, amount_minor: 12050 },
      payout_minimum_minor: 10000,
      manage_url: `http://localhost:4200/admin/${npo.id}/dashboard/payouts`,
    });
    expect(body.available_minor).toBe(12050);
    expect(body.savings_minor).toBe(3325);
  });

  test("below the minimum the grant balance is pending and nothing is due", async () => {
    const { key } = await seed({ cash: 20 });
    const body = await (await get(key.key)).json();
    expect(body.next_payout).toBeNull();
    expect(body.available_minor).toBe(0);
    expect(body.pending_minor).toBe(2000);
    expect(body.payout_minimum_minor).toBe(5000);
  });

  test("a bad or revoked key is 401", async () => {
    const { key, npo, staff } = await seed();
    expect((await get("nope")).status).toBe(401);
    expect((await get(null)).status).toBe(401);
    await revoke_key(as_db(db()), {
      id: key.id,
      npo_id: npo.id,
      revoked_by: staff.id,
    });
    expect((await get(key.key)).status).toBe(401);
  });
});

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
// the first read writes `availability.changed` and pushes it
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { partner_keys, partner_tenants } = await import("$/pg/schema/partner");
const { banking_apps } = await import("$/pg/schema/banking");
const { payouts, settlements } = await import("$/pg/schema/payout");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { mint_key } = await import("$/partner/keys");
const { loader } = await import("../../../../partner-api/src/routes/balance");
const { loader: dashboard_loader } =
  await import("#/routes/admin.$id.dashboard/api");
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
  await db().delete(payouts);
  await db().delete(settlements);
  await db().delete(banking_apps);
  await db().delete(npos);
  await db().delete(user);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// a default bank on file, since a payout needs somewhere to go
const seed_bank = async (
  npo_id: number,
  updated_at = "2026-06-01T00:00:00.000Z"
) => {
  await db().insert(banking_apps).values({
    id: "bank-1",
    npo_id,
    status: "default",
    date_created: updated_at,
    updated_at,
  });
};

// the grants run pays from pending payout rows: one of the npo's cash
const seed_pending = async (npo_id: number, amount: number) => {
  await db()
    .insert(payouts)
    .values({
      id: `pend-${npo_id}`,
      source_id: `dist-pend-${npo_id}`,
      npo_id,
      source: "donation",
      date: "2026-11-01T00:00:00.000Z",
      amount,
      type: "pending",
    });
};

const seed = async (over: Parameters<typeof seed_npo>[1] = {}, bank = true) => {
  const staff = (await seed_user(db(), "ada@test.com"))!;
  const npo = (await seed_npo(db(), {
    registration_number: "EIN-MINE",
    ...over,
  }))!;
  const key = await mint_key(as_db(db()), {
    npo_id: npo.id,
    minted_by: staff.id,
  });
  if (bank) await seed_bank(npo.id);
  if (over.cash) await seed_pending(npo.id, over.cash);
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

describe("the partner balance", () => {
  test("a due payout matches the dashboard's figures", async () => {
    const { npo, key } = await seed({
      cash: 120.5,
      liq: 33.25,
      lock_units: 12.34,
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
      available_minor: 12050,
      pending_minor: 0,
      savings_minor: 3325,
      // no nav history: a unit is priced at 1
      investments_minor: 1234,
      next_payout: { date: d.next_payout, amount_minor: 12050 },
      payout_blocked: null,
      payout_minimum_minor: 10000,
      relationship: "grantee",
      manage_url: `http://localhost:4200/admin/${npo.id}/dashboard/payouts`,
    });
    expect(d.bal_lock).toBeCloseTo(12.34);
  });
});

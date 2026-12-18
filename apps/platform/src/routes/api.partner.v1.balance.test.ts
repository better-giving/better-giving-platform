import { eq } from "drizzle-orm";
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
vi.mock("#/constants/env", async (io) => ({
  ...(await io<typeof import("#/constants/env")>()),
  base_url: "https://vite.example",
}));
const deductions = vi.hoisted(() => ({ on: false }));
const server_base = vi.hoisted(() => ({
  url: undefined as string | undefined,
}));
vi.mock("$/env", async (io) => {
  const real = await io<typeof import("$/env")>();
  return {
    ...real,
    get owed_deductions() {
      return deductions.on;
    },
    get base_url() {
      return server_base.url ?? real.base_url;
    },
  };
});
// before every gift here, so a row a run may net once its notice is sent
vi.mock("@/terms", async (io) => ({
  ...(await io<typeof import("@/terms")>()),
  TERMS_RECOVERY_FROM: "2026-01-01",
  TERMS_POSTED: "",
}));
// the first read writes `availability.changed` and pushes it
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { partner_keys, partner_tenants } = await import("$/pg/schema/partner");
const { banking_apps } = await import("$/pg/schema/banking");
const { payouts, settlements } = await import("$/pg/schema/payout");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { donations } = await import("$/pg/schema/donation");
const { owed_amounts, owed_notices } = await import("$/pg/schema/owed");
const { mint_key, revoke_key } = await import("$/partner/keys");
const npo_queries = await import("$/pg/queries/npo");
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
  deductions.on = false;
  server_base.url = undefined;
  await db().delete(rate_limit_windows);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(owed_notices);
  await db().delete(owed_amounts);
  await db().delete(donations);
  await db().delete(payouts);
  await db().delete(settlements);
  await db().delete(banking_apps);
  await db().delete(npos);
  await db().delete(user);
});

afterEach(() => {
  server_base.url = undefined;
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

// a returned transfer to bank `recipient`, which stays on file (as `status`)
// unless `bank` is false. the hold's date logic keys on the settlement date
const seed_returned_transfer = async (
  npo_id: number,
  recipient: string,
  bank_updated_at: string,
  o: { status?: "default" | "rejected"; bank?: boolean } = {}
) => {
  if (o.bank !== false)
    await db()
      .insert(banking_apps)
      .values({
        id: recipient,
        npo_id,
        status: o.status ?? "default",
        date_created: "2026-06-01T00:00:00.000Z",
        updated_at: bank_updated_at,
      });
  await db().insert(settlements).values({
    id: "sttl-1",
    other_id: "ref-1",
    npo_id,
    date: "2026-11-01T00:00:00.000Z",
    amount: 100,
    status: "returned",
    recipient_id: recipient,
  });
  await db().insert(payouts).values({
    id: "p-1",
    source_id: "dist-p-1",
    npo_id,
    source: "donation",
    date: "2026-10-01T00:00:00.000Z",
    amount: 100,
    type: "returned",
    settled_id: "sttl-1",
    settled_date: "2026-11-01T00:00:00.000Z",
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

// a gift refunded after its grant went out, the npo owing `usd` on it
const seed_owed = async (npo_id: number, usd: number) => {
  await db()
    .insert(donations)
    .values({
      id: `don-owed-${npo_id}`,
      created_at: "2026-08-01T00:00:00.000Z",
      upusd: 1,
      status: "refunded_loss",
      amount_base: usd,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    });
  const [owed] = await db()
    .insert(owed_amounts)
    .values({
      donation_id: `don-owed-${npo_id}`,
      npo_id,
      source: "refund",
      source_ref: `re_${npo_id}`,
      recorded_at: "2026-09-15T00:00:00.000Z",
      received_usd: usd,
    })
    .returning({ id: owed_amounts.id });
  await db().insert(owed_notices).values({
    owed_id: owed!.id,
    kind: "recorded",
    created_at: "2026-09-15T00:00:00.000Z",
    sent_at: "2026-09-15T00:00:00.000Z",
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

// a second nonprofit, with its own staff user and key
const seed_second = async (over: Parameters<typeof seed_npo>[1] = {}) => {
  const staff = (await seed_user(db(), "bo@test.com"))!;
  const npo = (await seed_npo(db(), {
    registration_number: "EIN-OTHER",
    name: "Other NPO",
    ...over,
  }))!;
  const key = await mint_key(as_db(db()), {
    npo_id: npo.id,
    minted_by: staff.id,
  });
  await db()
    .insert(banking_apps)
    .values({ id: "bank-2", npo_id: npo.id, status: "default" });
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

describe("GET /api/partner/v1/balance", () => {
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
      manage_url: `http://localhost:4200/admin/${npo.id}/dashboard/payouts`,
    });
    expect(d.bal_lock).toBeCloseTo(12.34);
  });

  test("manage_url reads BASE_URL from $/env rather than VITE_BASE_URL", async () => {
    server_base.url = "https://server-base.example";
    const { npo, key } = await seed();
    const body = await (await get(key.key)).json();
    expect(body.manage_url).toBe(
      `https://server-base.example/admin/${npo.id}/dashboard/payouts`
    );
  });

  test("a due payout lands on the next grants run, a literal date", async () => {
    const { key } = await seed({ cash: 120.5, payout_minimum: 100 });
    const body = await (await get(key.key)).json();
    // trigger 2026-11-25T00:00Z already fired; its run follows a day later
    expect(body.next_payout).toEqual({
      date: "2026-11-26T00:00:00.000Z",
      amount_minor: 12050,
    });
  });

  test("once that run has passed, the next payout is the following trigger's", async () => {
    vi.setSystemTime(new Date("2026-11-26T00:00:01.000Z"));
    const { key } = await seed({ cash: 120.5, payout_minimum: 100 });
    const body = await (await get(key.key)).json();
    expect(body.next_payout.date).toBe("2026-11-29T00:00:00.000Z");
  });

  test("cash exactly at the minimum is due", async () => {
    const { key } = await seed({ cash: 50 });
    const body = await (await get(key.key)).json();
    expect(body.available_minor).toBe(5000);
    expect(body.pending_minor).toBe(0);
    expect(body.next_payout).toEqual({
      date: "2026-11-26T00:00:00.000Z",
      amount_minor: 5000,
    });
  });

  test("one cent below the minimum is pending, not due", async () => {
    const { key } = await seed({ cash: 49.99 });
    const body = await (await get(key.key)).json();
    expect(body.available_minor).toBe(0);
    expect(body.pending_minor).toBe(4999);
    expect(body.next_payout).toBeNull();
  });

  test("a custom minimum moves the threshold both ways", async () => {
    const { key } = await seed({ cash: 120, payout_minimum: 150 });
    const body = await (await get(key.key)).json();
    expect(body.payout_minimum_minor).toBe(15000);
    expect(body.available_minor).toBe(0);
    expect(body.pending_minor).toBe(12000);
    expect(body.next_payout).toBeNull();

    const low = await seed_second({ cash: 20, payout_minimum: 10 });
    const low_body = await (await get(low.key.key)).json();
    expect(low_body.payout_minimum_minor).toBe(1000);
    expect(low_body.available_minor).toBe(2000);
    expect(low_body.next_payout?.amount_minor).toBe(2000);
  });

  test("each key reads only its own nonprofit's figures", async () => {
    const a = await seed({ cash: 120.5, liq: 33.25, payout_minimum: 100 });
    const b = await seed_second({ cash: 7, liq: 9.5, payout_minimum: 20 });
    expect(a.npo.id).not.toBe(b.npo.id);

    const body_a = await (await get(a.key.key)).json();
    expect(body_a).toMatchObject({
      available_minor: 12050,
      pending_minor: 0,
      savings_minor: 3325,
      payout_minimum_minor: 10000,
      manage_url: `http://localhost:4200/admin/${a.npo.id}/dashboard/payouts`,
    });

    const body_b = await (await get(b.key.key)).json();
    expect(body_b).toMatchObject({
      available_minor: 0,
      pending_minor: 700,
      savings_minor: 950,
      payout_minimum_minor: 2000,
      next_payout: null,
      manage_url: `http://localhost:4200/admin/${b.npo.id}/dashboard/payouts`,
    });
  });

  test("below the minimum the grant balance is pending and nothing is due", async () => {
    const { key } = await seed({ cash: 20 });
    const body = await (await get(key.key)).json();
    expect(body.next_payout).toBeNull();
    expect(body.available_minor).toBe(0);
    expect(body.pending_minor).toBe(2000);
    expect(body.payout_minimum_minor).toBe(5000);
  });

  test("no payout method: no date, the balance keeps its status", async () => {
    const { key } = await seed({ cash: 120.5, payout_minimum: 100 }, false);
    const body = await (await get(key.key)).json();
    expect(body).toMatchObject({
      available_minor: 12050,
      pending_minor: 0,
      next_payout: null,
      payout_blocked: "no_payout_method",
    });
  });

  test("a payout on hold after a returned transfer: no date, reason on_hold", async () => {
    const { npo, key } = await seed(
      { cash: 120.5, payout_minimum: 100 },
      false
    );
    // the default account is the one the transfer bounced from
    await seed_returned_transfer(npo.id, "old", "2026-11-10T00:00:00.000Z");
    const body = await (await get(key.key)).json();
    expect(body).toMatchObject({
      available_minor: 12050,
      next_payout: null,
      payout_blocked: "on_hold",
    });
  });

  test("a hold with no default bank on file reads on_hold, not no_payout_method", async () => {
    const { npo, key } = await seed(
      { cash: 120.5, payout_minimum: 100 },
      false
    );
    await seed_returned_transfer(npo.id, "old", "2026-11-10T00:00:00.000Z", {
      bank: false,
    });
    const body = await (await get(key.key)).json();
    expect(body).toMatchObject({
      next_payout: null,
      payout_blocked: "on_hold",
    });
  });

  test("cash beyond the pending rows stays pending, and only the plan's rows are available", async () => {
    // a returned transfer's credit sits in cash while its row is not pending
    const { npo, key } = await seed({ cash: 150, payout_minimum: 100 });
    await db()
      .delete(payouts)
      .where(eq(payouts.id, `pend-${npo.id}`));
    await seed_pending(npo.id, 120);
    const body = await (await get(key.key)).json();
    expect(body.available_minor).toBe(12000);
    expect(body.pending_minor).toBe(3000);
    expect(body.next_payout.amount_minor).toBe(12000);
  });

  test("pending rows beyond the cash are capped at the cash, so available and pending add up to the balance", async () => {
    const { npo, key } = await seed({ cash: 100, payout_minimum: 100 });
    await db()
      .delete(payouts)
      .where(eq(payouts.id, `pend-${npo.id}`));
    await seed_pending(npo.id, 130);
    const body = await (await get(key.key)).json();
    expect(body.available_minor).toBe(10000);
    expect(body.pending_minor).toBe(0);
  });

  test("the hold lifts once a different default bank is approved after the return", async () => {
    const { npo, key } = await seed(
      { cash: 120.5, payout_minimum: 100 },
      false
    );
    await seed_returned_transfer(npo.id, "old", "2026-11-10T00:00:00.000Z", {
      status: "rejected",
    });
    await db().insert(banking_apps).values({
      id: "new",
      npo_id: npo.id,
      status: "default",
      date_created: "2026-11-20T00:00:00.000Z",
      updated_at: "2026-11-20T00:00:00.000Z",
    });
    const body = await (await get(key.key)).json();
    expect(body.payout_blocked).toBeNull();
    expect(body.next_payout).toEqual({
      date: "2026-11-26T00:00:00.000Z",
      amount_minor: 12050,
    });
  });

  test("an inactive nonprofit: no date, reason inactive", async () => {
    const { key } = await seed({
      cash: 120.5,
      payout_minimum: 100,
      active: false,
    });
    const body = await (await get(key.key)).json();
    expect(body).toMatchObject({
      available_minor: 12050,
      next_payout: null,
      payout_blocked: "inactive",
    });
  });

  test("inactive outranks a missing bank and a return hold", async () => {
    const { npo, key } = await seed(
      { cash: 120.5, payout_minimum: 100, active: false },
      false
    );
    // no bank, and a returned transfer from a bank no longer on file
    await seed_returned_transfer(npo.id, "gone", "2026-11-10T00:00:00.000Z", {
      bank: false,
    });
    const body = await (await get(key.key)).json();
    expect(body.payout_blocked).toBe("inactive");
    expect(body.next_payout).toBeNull();
  });

  test("inactive outranks a manual wire", async () => {
    const { key } = await seed(
      {
        cash: 120.5,
        payout_minimum: 100,
        payout_method: "manual_wire",
        active: false,
      },
      false
    );
    const body = await (await get(key.key)).json();
    expect(body.payout_blocked).toBe("inactive");
    expect(body.next_payout).toBeNull();
  });

  test("a manual-wire nonprofit at the minimum keeps its date, unblocked", async () => {
    const { key } = await seed(
      { cash: 120.5, payout_minimum: 100, payout_method: "manual_wire" },
      false
    );
    const body = await (await get(key.key)).json();
    expect(body.payout_blocked).toBeNull();
    expect(body.next_payout).toEqual({
      date: expect.any(String),
      amount_minor: 12050,
    });
  });

  test("a manual-wire nonprofit is not held by a returned transfer", async () => {
    const { npo, key } = await seed(
      { cash: 120.5, payout_minimum: 100, payout_method: "manual_wire" },
      false
    );
    await seed_returned_transfer(npo.id, "old", "2026-11-10T00:00:00.000Z");
    const body = await (await get(key.key)).json();
    expect(body.payout_blocked).toBeNull();
    expect(body.next_payout).toEqual({
      date: expect.any(String),
      amount_minor: 12050,
    });
  });

  test("blocked below the minimum: the reason shows, the balance stays pending, no date", async () => {
    const { key } = await seed({ cash: 20 }, false);
    const body = await (await get(key.key)).json();
    expect(body).toMatchObject({
      available_minor: 0,
      pending_minor: 2000,
      next_payout: null,
      payout_blocked: "no_payout_method",
    });
  });

  test("a nonprofit gone after the key check: zeros, the default minimum, nothing blocked", async () => {
    const { key } = await seed({ cash: 120.5, liq: 33.25 });
    // only a delete racing the read reaches this; the key check already passed
    vi.spyOn(npo_queries, "npo_get").mockResolvedValueOnce(undefined);
    const res = await get(key.key);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      available_minor: 0,
      pending_minor: 0,
      savings_minor: 0,
      investments_minor: 0,
      next_payout: null,
      payout_blocked: null,
      payout_minimum_minor: 5000,
    });
  });

  test("netting off: $150 pending against $93.20 owed is a dated $150 payout", async () => {
    const { npo, key } = await seed({ cash: 150, payout_minimum: 100 });
    await seed_owed(npo.id, 93.2);
    const body = await (await get(key.key)).json();
    expect(body).toMatchObject({
      available_minor: 15000,
      pending_minor: 0,
      next_payout: { amount_minor: 15000 },
      payout_blocked: null,
    });
  });

  test("netting on: the same $93.20 owed leaves $56.80, under the $100 minimum, so no payout and the balance stays whole", async () => {
    deductions.on = true;
    const { npo, key } = await seed({ cash: 150, payout_minimum: 100 });
    await seed_owed(npo.id, 93.2);
    const body = await (await get(key.key)).json();
    expect(body).toMatchObject({
      available_minor: 0,
      pending_minor: 15000,
      next_payout: null,
      payout_blocked: null,
    });
  });

  test("netting on: a payout over the minimum is sent net of what is owed", async () => {
    deductions.on = true;
    const { npo, key } = await seed({ cash: 250, payout_minimum: 100 });
    await seed_owed(npo.id, 93.2);
    const body = await (await get(key.key)).json();
    expect(body).toMatchObject({
      available_minor: 25000,
      pending_minor: 0,
      next_payout: { amount_minor: 15680 },
    });
  });

  test("netting on: owing all of it sends no transfer, so no date and no bank is needed", async () => {
    deductions.on = true;
    const { npo, key } = await seed({ cash: 80, payout_minimum: 50 }, false);
    await seed_owed(npo.id, 93.2);
    const body = await (await get(key.key)).json();
    expect(body).toMatchObject({
      available_minor: 0,
      pending_minor: 8000,
      next_payout: null,
      payout_blocked: null,
    });
  });

  test("netting on: no bank is still blocked when a transfer would go", async () => {
    deductions.on = true;
    const { key } = await seed({ cash: 250, payout_minimum: 100 }, false);
    const body = await (await get(key.key)).json();
    expect(body).toMatchObject({
      next_payout: null,
      payout_blocked: "no_payout_method",
    });
  });

  test("$49.999 against a $50 minimum rounds to the run's cents and pays $50.00", async () => {
    const { key } = await seed({ cash: 49.999, payout_minimum: 50 });
    const body = await (await get(key.key)).json();
    expect(body).toMatchObject({
      available_minor: 5000,
      next_payout: { amount_minor: 5000 },
    });
  });

  test("$49.994 rounds to $49.99 and stays under the $50 minimum", async () => {
    const { key } = await seed({ cash: 49.994, payout_minimum: 50 });
    const body = await (await get(key.key)).json();
    expect(body).toMatchObject({
      available_minor: 0,
      pending_minor: 4999,
      next_payout: null,
    });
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

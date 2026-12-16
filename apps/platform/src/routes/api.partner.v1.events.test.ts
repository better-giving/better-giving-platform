import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { seed_partner } from "#/__tests__/fixtures/partner";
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
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { user } = await import("$/pg/schema/auth");
const { donations } = await import("$/pg/schema/donation");
const { npos } = await import("$/pg/schema/npo");
const { partner_events, partner_keys, partner_payments, partner_tenants } =
  await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { RouterContextProvider } = await import("react-router");
const { partner_internal_npo_context } = await import("$/cloudflare");
const { ensure_partner_tenant, mint_key } = await import("$/partner/keys");
const { emit_event } = await import("$/partner/events");
const { emit_reversal_event } = await import("$/partner/payment-events");
const events = await import("./api.partner.v1.events");
const reversals = await import("./api.partner.v1.reversals_.$id");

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
  await db().delete(partner_payments);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(donations);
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
  const other = await mint_key(as_db(db()), {
    npo_id: theirs.id,
    minted_by: staff.id,
  });
  return { mine, theirs, key, other };
};

const pull = (token: string | null, query = "") =>
  events.loader({
    request: new Request(`https://app.test/api/partner/v1/events${query}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
    params: {},
    context: {},
  } as never);

const reversal = (token: string, id: string) =>
  reversals.loader({
    request: new Request(`https://app.test/api/partner/v1/reversals/${id}`, {
      headers: { authorization: `Bearer ${token}` },
    }),
    params: { id },
    context: {},
  } as never);

const put = (npo_id: number, key: string, extra: object = {}) =>
  emit_event(as_db(db()), {
    npo_id,
    type: "payment.refunded",
    dedupe_key: key,
    data: { key },
    ...extra,
  });

describe("GET /api/partner/v1/events", () => {
  test("a key pulls its own nonprofit's events in order, with a cursor", async () => {
    const { mine, theirs, key } = await seed_two();
    await put(mine.id, "a");
    await put(theirs.id, "theirs");
    await put(mine.id, "b");

    const res = await pull(key.key);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(
      body.events.map((e: { data: { key: string } }) => e.data.key)
    ).toEqual(["a", "b"]);
    expect(body.events.map((e: { seq: number }) => e.seq)).toEqual([1, 2]);
    expect(body.next_cursor).toBe(2);

    const next = await (await pull(key.key, "?after=1&limit=1")).json();
    expect(next.events.map((e: { seq: number }) => e.seq)).toEqual([2]);
  });

  test("the tenant is the key's: a body, query or header naming another changes nothing", async () => {
    const { mine, theirs, key } = await seed_two();
    await put(theirs.id, "theirs");
    await put(mine.id, "mine");

    const res = await events.loader({
      request: new Request(
        `https://app.test/api/partner/v1/events?npo_id=${theirs.id}`,
        {
          headers: {
            authorization: `Bearer ${key.key}`,
            "x-npo-id": String(theirs.id),
          },
        }
      ),
      params: {},
      context: {},
    } as never);

    const body = await res.json();
    expect(
      body.events.map((e: { data: { key: string } }) => e.data.key)
    ).toEqual(["mine"]);
  });

  test("refuses a missing key and a malformed cursor or limit", async () => {
    const { key } = await seed_two();

    expect((await pull(null)).status).toBe(401);
    for (const q of ["?after=-1", "?after=x", "?limit=0", "?limit=101"]) {
      const res = await pull(key.key, q);
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("invalid_request");
    }
  });

  test("a cursor older than the 90 days kept is 410 cursor_expired", async () => {
    const { mine, key } = await seed_two();
    await put(mine.id, "a");
    await put(mine.id, "b");
    await db()
      .update(partner_events)
      .set({ created_at: "2026-01-01T00:00:00.000Z" });
    await put(mine.id, "c");

    const res = await pull(key.key, "?after=1");

    expect(res.status).toBe(410);
    const body = await res.json();
    expect(body.code).toBe("cursor_expired");
    expect(body.detail).toBe(expired_detail(3));
  });

  test("a cursor past the newest event is 410 cursor_expired naming the newest seq", async () => {
    const { mine, key } = await seed_two();
    await put(mine.id, "a");
    await put(mine.id, "b");

    const res = await pull(key.key, "?after=7");

    expect(res.status).toBe(410);
    const body = await res.json();
    expect(body.code).toBe("cursor_expired");
    expect(body.detail).toBe(expired_detail(2));
    expect(body.error.message).toBe(expired_detail(2));
  });

  test("authenticates via PartnerInternal context without a bearer key", async () => {
    const mine = (await seed_npo(db(), { registration_number: "EIN-BIND-1" }))!;
    const theirs = (await seed_npo(db(), {
      registration_number: "EIN-BIND-2",
    }))!;
    await ensure_partner_tenant(as_db(db()), mine.id);
    await ensure_partner_tenant(as_db(db()), theirs.id);
    await put(mine.id, "mine-bound");
    await put(theirs.id, "theirs-bound");

    const context = new RouterContextProvider();
    context.set(partner_internal_npo_context, mine.id);
    const res = await events.loader({
      request: new Request("https://app.test/api/partner/v1/events"),
      params: {},
      context,
    } as never);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(
      body.events.map((e: { data: { key: string } }) => e.data.key)
    ).toEqual(["mine-bound"]);
  });
});

const expired_detail = (seq: number) =>
  `Events before this cursor are no longer kept, or this cursor is past the newest event (seq ${seq}). Read readiness and the payments you track, then pull from the start.`;

describe("GET /api/partner/v1/reversals/{id}", () => {
  test("reads a reversal the key's nonprofit holds, and no one else's", async () => {
    const { mine, key, other } = await seed_two();
    await db().insert(donations).values({
      id: "don-rev-1",
      upusd: 1,
      status: "refunded",
      amount_base: 100,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    });
    await seed_partner(db(), { npo_id: mine.id, donation_id: "don-rev-1" });
    await emit_reversal_event(as_db(db()), {
      donation_id: "don-rev-1",
      type: "payment.refunded",
      kind: "refund",
      ref: "re_1",
      occurred_at: "2026-11-02T00:00:00.000Z",
    });

    const res = await reversal(key.key, "re_1");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: "re_1",
      payment_id: "don-rev-1",
      gift_id: "gift-don-rev-1",
      kind: "refund",
      amount: {
        gift: 9000,
        gift_fee_cover: 500,
        contribution: 400,
        contribution_fee_cover: 100,
      },
      currency: "USD",
      occurred_at: "2026-11-02T00:00:00.000Z",
    });

    expect((await reversal(other.key, "re_1")).status).toBe(404);
    expect((await reversal(key.key, "re_none")).status).toBe(404);
  });
});

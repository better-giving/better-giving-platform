import { eq, sql } from "drizzle-orm";
import Stripe from "stripe";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import {
  donation_donors,
  donation_recipients,
  donations,
} from "$/pg/schema/donation";
import { npos } from "$/pg/schema/npo";
import {
  partner_events,
  partner_keys,
  partner_payments,
  partner_recurring,
  partner_tenants,
} from "$/pg/schema/partner";
import { subscriptions } from "$/pg/schema/subscription";
import type { TestDb } from "$/pg/test-utils/pglite";

// --- mocks (hoisted) ---

// the guard this suite is about is a db row that has to outlive stripe's
// idempotency key, so the db is real: a mocked donation_get would answer from
// whatever the test handed it and prove nothing about what was persisted.
const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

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

/**
 * stands in for stripe's idempotency layer as documented: the result of the
 * first request for a key is saved and replayed to every later request
 * carrying it, so a retry gets back the original object instead of a new one.
 * a request with no key is always a fresh write — which is the bug this
 * suite exists to catch.
 *
 * `forget` drops the saved results, which is what stripe does to keys older
 * than 24h. past that window a redelivery is a fresh write and only the db
 * can stop it.
 *
 * @see https://docs.stripe.com/api/idempotent_requests
 */
const idempotent = <T>(mint: (n: number) => T) => {
  const saved = new Map<string, T>();
  const minted: T[] = [];
  const fn = vi.fn(async (_params: any, opts?: { idempotencyKey?: string }) => {
    const key = opts?.idempotencyKey;
    if (key && saved.has(key)) return saved.get(key)!;
    const obj = mint(minted.length + 1);
    minted.push(obj);
    if (key) saved.set(key, obj);
    return obj;
  });
  return { fn, minted, forget: () => saved.clear() };
};

// the order-row write is the second of two, and only a real failure between
// them shows whether they are one unit. everything else in the module stays
// real — donation_get is what the guard reads back.
const fail_order_write = vi.hoisted(() => ({ current: false }));
vi.mock("$/pg/queries/donation", async (orig) => {
  const real = await orig<typeof import("$/pg/queries/donation")>();
  return {
    ...real,
    donation_update: (...args: Parameters<typeof real.donation_update>) => {
      if (!fail_order_write.current) return real.donation_update(...args);
      fail_order_write.current = false;
      return Promise.reject(new Error("pg unavailable"));
    },
  };
});

const subs = vi.hoisted(() => ({ current: null as any }));
const prices = vi.hoisted(() => ({ current: null as any }));

const stripe_stop = vi.hoisted(() => ({
  retrieve: vi.fn(),
  cancel: vi.fn(),
  list: vi.fn(),
  si_cancel: vi.fn(),
  si_retrieve: vi.fn(),
}));
vi.mock("$/kit/stripe", () => ({
  stripe: {
    subscriptions: {
      create: (...a: any[]) => subs.current.fn(...a),
      retrieve: stripe_stop.retrieve,
      cancel: stripe_stop.cancel,
      list: stripe_stop.list,
    },
    prices: { create: (...a: any[]) => prices.current.fn(...a) },
    setupIntents: {
      cancel: stripe_stop.si_cancel,
      retrieve: stripe_stop.si_retrieve,
    },
  },
}));
vi.mock("#/errors/report", () => ({
  report_error: vi.fn(),
  report_degraded: vi.fn(),
}));

const enqueue = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}), enqueue }));

// --- imports (after mocks) ---

import { seed_partner_recurring } from "#/__tests__/fixtures/partner";
import { retry_stops } from "$/partner/recurring-stop";
import { create_test_db } from "$/pg/test-utils/pglite";
import { handle_setup_intent_succeeded } from "./setup-intent-succeeded";

// --- setup ---

const ORDER_ID = "order-1";
const SUB_CREATED = 1767225600; // 2026-01-01T00:00:00Z
const PERIOD_END = 1769904000; // 2026-02-01T00:00:00Z

let npo_id: number;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

/** what stripe hands back from subscriptions.create */
const stripe_sub = (n: number) => ({
  id: `sub_${n}`,
  created: SUB_CREATED,
  items: {
    data: [
      {
        current_period_end: PERIOD_END,
        price: {
          id: `price_${n}`,
          product: "prod_1",
          recurring: { interval: "month", interval_count: 1 },
        },
      },
    ],
  },
});

beforeEach(async () => {
  vi.clearAllMocks();
  fail_order_write.current = false;
  subs.current = idempotent(stripe_sub);
  prices.current = idempotent((n) => ({ id: `price_${n}` }));
  stripe_stop.retrieve.mockResolvedValue({ status: "active" });
  stripe_stop.cancel.mockResolvedValue({ status: "canceled" });
  stripe_stop.list.mockResolvedValue({ data: [] });

  const db = test_db.current!.db;
  await db.delete(donation_donors);
  await db.delete(donation_recipients);
  await db.delete(donations);
  await db.delete(subscriptions);
  await db.delete(partner_events);
  await db.delete(partner_recurring);
  await db.delete(partner_payments);
  await db.delete(partner_keys);
  await db.delete(partner_tenants);
  await db.delete(npos);

  const [npo] = await db
    .insert(npos)
    .values({
      registration_number: "EIN-SETUP-INTENT",
      name: "Freegan Food Foundation",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
    })
    .returning();
  npo_id = npo!.id;

  await db.insert(donations).values({
    id: ORDER_ID,
    upusd: 1,
    status: "confirmed",
    amount_base: 100,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "monthly",
    source: "bg-marketplace",
    via: "stripe:card",
  });
  await db.insert(donation_recipients).values({
    donation_id: ORDER_ID,
    npo_id,
    name: "Freegan Food Foundation",
    type: "npo",
  });
  await db.insert(donation_donors).values({
    donation_id: ORDER_ID,
    email: "donor@test.com",
    name: "Ada Lovelace",
  });
});

const intent = (id: string) => ({
  object: {
    id,
    customer: "cus_1",
    payment_method: "pm_1",
    metadata: { order_id: ORDER_ID },
  },
});

const order_row = () =>
  test_db
    .current!.db.select()
    .from(donations)
    .where(eq(donations.id, ORDER_ID))
    .then((r) => r[0]!);

const sub_rows = () => test_db.current!.db.select().from(subscriptions);

describe("handle_setup_intent_succeeded - redelivery", () => {
  test("a redelivered setup intent leaves the donor on one subscription", async () => {
    await handle_setup_intent_succeeded(intent("seti_1") as any);
    await handle_setup_intent_succeeded(intent("seti_1") as any);

    // two live subscriptions bills the donor twice every period, and nothing
    // downstream would notice
    expect(subs.current.minted).toHaveLength(1);
  });

  test("bills the gift's exact total each period, cents included", async () => {
    // $100 + covered fees: fractional, as cover-fees almost always is
    await test_db
      .current!.db.update(donations)
      .set({ amount_fee_allowance: 1.43 })
      .where(eq(donations.id, ORDER_ID));

    await handle_setup_intent_succeeded(intent("seti_1") as any);

    const [price_params] = prices.current.fn.mock.calls[0]!;
    const [sub_params] = subs.current.fn.mock.calls[0]!;
    const billed =
      price_params.unit_amount * (sub_params.items[0].quantity ?? 1);
    expect(billed).toBe(10_143);
    expect((await sub_rows())[0]!.amount).toBe(101.43);
  });

  test("a redelivered setup intent does not mint a second price", async () => {
    await handle_setup_intent_succeeded(intent("seti_1") as any);
    await handle_setup_intent_succeeded(intent("seti_1") as any);

    expect(prices.current.minted).toHaveLength(1);
  });

  test("the order row records the subscription it was put on", async () => {
    await handle_setup_intent_succeeded(intent("seti_1") as any);

    // the guard below is only as durable as this write. until the first
    // invoice settles nothing else records it on the order row.
    expect((await order_row()).subscription_id).toBe("sub_1");
  });

  test("a redelivery past the idempotency window is stopped by the order row", async () => {
    await handle_setup_intent_succeeded(intent("seti_1") as any);

    // stripe prunes idempotency keys once they are 24h old. a us_bank_account
    // donor's first invoice takes days, so nothing else has written the
    // subscription onto the order by the time a hand redelivery lands.
    subs.current.forget();
    prices.current.forget();

    await handle_setup_intent_succeeded(intent("seti_1") as any);

    expect(subs.current.minted).toHaveLength(1);
  });

  test("a different setup intent still creates its own subscription", async () => {
    await handle_setup_intent_succeeded(intent("seti_1") as any);

    // the first intent's subscription is on the order row now, so a second
    // intent has to be let through by something other than the guard
    await test_db
      .current!.db.update(donations)
      .set({ subscription_id: null })
      .where(eq(donations.id, ORDER_ID));

    await handle_setup_intent_succeeded(intent("seti_2") as any);

    expect(subs.current.minted).toHaveLength(2);
  });
});

describe("handle_setup_intent_succeeded - a half-written pair", () => {
  test("an order-row write that fails takes the subscriptions row with it", async () => {
    fail_order_write.current = true;

    await expect(
      handle_setup_intent_succeeded(intent("seti_1") as any)
    ).rejects.toThrow("pg unavailable");

    // the two writes are one unit. a subscriptions row with nothing pointing
    // at it is a live stripe subscription the order row does not know about,
    // and the guard that stops a second one reads that row.
    expect(await sub_rows()).toHaveLength(0);
  });

  test("the redelivery after that failure lands both writes", async () => {
    fail_order_write.current = true;
    await expect(
      handle_setup_intent_succeeded(intent("seti_1") as any)
    ).rejects.toThrow();

    await handle_setup_intent_succeeded(intent("seti_1") as any);

    // stripe replays the saved subscription for the key, so the donor is on
    // the one that already exists rather than a second one
    expect(subs.current.minted).toHaveLength(1);
    expect(await sub_rows()).toHaveLength(1);
    expect((await order_row()).subscription_id).toBe("sub_1");
  });
});

describe("handle_setup_intent_succeeded - a gift the partner site ended", () => {
  const end_gift = () =>
    test_db
      .current!.db.update(partner_recurring)
      .set({ state: "ended", ended_at: new Date().toISOString() })
      .where(eq(partner_recurring.order_id, ORDER_ID));

  test("a setup intent that succeeds after the partner cancel makes no subscription", async () => {
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    await end_gift();

    await handle_setup_intent_succeeded(intent("seti_1") as any);

    expect(subs.current.minted).toHaveLength(0);
    expect(await sub_rows()).toHaveLength(0);
  });

  test("a cancel landing while the subscription is made leaves none live", async () => {
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    // the partner cancel commits after the handler's first check and before
    // the subscription is recorded: it found no subscription to stop
    const make = subs.current.fn.getMockImplementation()!;
    subs.current.fn.mockImplementationOnce(async (...a: any[]) => {
      await end_gift();
      return make(...a);
    });

    await handle_setup_intent_succeeded(intent("seti_1") as any);

    expect(subs.current.minted).toHaveLength(1);
    const [row] = await sub_rows();
    expect(row!.status).toBe("inactive");
    expect(stripe_stop.cancel).toHaveBeenCalledWith("sub_1", expect.anything());
    const [rec] = await test_db.current!.db.select().from(partner_recurring);
    expect(rec!.stop_confirmed_at).not.toBeNull();
  });

  test("a stop that fails after the subscription is recorded is held, and the sweep stops it", async () => {
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    const make = subs.current.fn.getMockImplementation()!;
    subs.current.fn.mockImplementationOnce(async (...a: any[]) => {
      await end_gift();
      return make(...a);
    });
    stripe_stop.cancel.mockRejectedValueOnce(new Error("stripe down"));

    await handle_setup_intent_succeeded(intent("seti_1") as any);

    const [held] = await test_db.current!.db.select().from(partner_recurring);
    expect(held).toMatchObject({
      stop_kind: "stripe_subscription",
      stop_id: "sub_1",
      stop_attempts: 1,
      stop_confirmed_at: null,
    });
    await test_db
      .current!.db.update(partner_recurring)
      .set({ stop_next_at: sql`now()` });
    expect(await retry_stops(test_db.current!.db as never)).toBe(1);
    expect(stripe_stop.cancel).toHaveBeenCalledTimes(2);
  });

  test("an ended gift's redelivery stops the subscription an earlier delivery made at stripe and never recorded", async () => {
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    await end_gift();
    stripe_stop.si_cancel.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        type: "invalid_request_error",
        code: "setup_intent_unexpected_state",
        message: "succeeded",
      })
    );
    stripe_stop.si_retrieve.mockResolvedValue({
      status: "succeeded",
      customer: "cus_1",
    });
    stripe_stop.list.mockResolvedValue({
      data: [
        { id: "sub_9", status: "active", metadata: { order_id: ORDER_ID } },
      ],
    });

    await handle_setup_intent_succeeded(intent("seti_1") as any);

    expect(subs.current.minted).toHaveLength(0);
    expect(stripe_stop.cancel).toHaveBeenCalledWith("sub_9", expect.anything());
  });

  test("a gift still running keeps its subscription live", async () => {
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });

    await handle_setup_intent_succeeded(intent("seti_1") as any);

    expect((await sub_rows())[0]!.status).toBe("active");
    expect(enqueue).not.toHaveBeenCalled();
  });
});

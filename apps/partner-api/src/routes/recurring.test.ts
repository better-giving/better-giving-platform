import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { events_of } from "$/__tests__/fixtures/partner";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const si_create = vi.hoisted(() => vi.fn());
const si_cancel = vi.hoisted(() => vi.fn());
const sub_cancel = vi.hoisted(() => vi.fn());
const sub_retrieve = vi.hoisted(() => vi.fn());
const cancel_subscription = vi.hoisted(() => vi.fn());
const create_subscription = vi.hoisted(() => vi.fn());
const customer_with_currency = vi.hoisted(() => vi.fn(async () => "cus_1"));
const enqueue = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("$/kit/queue", () => ({
  schedule: vi.fn(async () => {}),
  enqueue,
}));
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
vi.mock("@/errors/report", () => ({
  report_error: vi.fn(),
  report_degraded: vi.fn(),
}));
vi.mock("$/kit/stripe", () => ({
  stripe: {
    setupIntents: { create: si_create, cancel: si_cancel },
    subscriptions: { retrieve: sub_retrieve, cancel: sub_cancel },
  },
}));
vi.mock("$/kit/paypal", () => ({
  paypal: { create_subscription, cancel_subscription },
}));
vi.mock("$/kit/slack", () => ({ fiat_monitor: { send_alert: vi.fn() } }));
vi.mock("$/kit/chariot", () => ({ chariot: {} }));
vi.mock("$/env", async (real) => {
  const env = await real<typeof import("$/env")>();
  return {
    ...env,
    paypal: {
      ...env.paypal,
      plans: { ...env.paypal.plans, monthly: '{"USD":"P-MONTHLY"}' },
    },
  };
});
const upusd = vi.hoisted(() => vi.fn(async (_: string) => 1));
vi.mock("$/unit-per-usd", () => ({ unit_per_usd: upusd }));
vi.mock("$/donation-intents/stripe/customer-with-currency", () => ({
  customer_with_currency,
}));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { donation_tributes, donations } = await import("$/pg/schema/donation");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { subscriptions } = await import("$/pg/schema/subscription");
const {
  partner_events,
  partner_keys,
  partner_payments,
  partner_recurring,
  partner_tenants,
} = await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { config, currency_rates } = await import("$/pg/schema/country");
const { save_stripe_currencies } = await import("$/partner/currencies");
const { mint_key } = await import("$/partner/keys");
const { retry_stops } = await import("$/partner/recurring-stop");
const { donation_get } = await import("$/pg/queries/donation");
const { action } = await import("./recurring");
const { loader: read } = await import("./recurring.$id");
const { action: cancel } = await import("./recurring.$id.cancel");

type Db = Parameters<typeof mint_key>[0];
const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  si_create.mockResolvedValue({ client_secret: "seti_1_secret_x" });
  si_cancel.mockResolvedValue({ id: "seti_1", status: "canceled" });
  sub_retrieve.mockResolvedValue({ status: "active" });
  sub_cancel.mockResolvedValue({ status: "canceled" });
  cancel_subscription.mockResolvedValue(undefined);
  create_subscription.mockResolvedValue({ id: "I-SUB1" });
  await db().delete(partner_events);
  await db().delete(partner_recurring);
  await db().delete(partner_payments);
  await db().delete(donations);
  await db().delete(subscriptions);
  await db().delete(rate_limit_windows);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(npos);
  await db().delete(user);
});

const seed = async () => {
  const staff = (await seed_user(db(), "ada@test.com"))!;
  const mine = (await seed_npo(db(), {
    registration_number: "EIN-MINE",
    donate_methods: ["stripe", "stripe_bank"],
    donate_frequencies: ["one-time", "monthly"],
  }))!;
  const theirs = (await seed_npo(db(), {
    registration_number: "EIN-THEM",
    donate_methods: ["stripe"],
    donate_frequencies: ["one-time", "monthly"],
  }))!;
  const mint = (npo_id: number) =>
    mint_key(db() as unknown as Db, { npo_id, minted_by: staff.id });
  return {
    mine,
    theirs,
    key: await mint(mine.id),
    other: await mint(theirs.id),
  };
};

const body = (patch: Record<string, unknown> = {}) => ({
  gift_id: "gift-1",
  amount: {
    gift: 2000,
    gift_fee_cover: 90,
    contribution: 0,
    contribution_fee_cover: 0,
  },
  currency: "USD",
  method: "card",
  contribution_offered: false,
  deployment_origin: "https://giving.example.org",
  donor: { email: "Donor@Example.org", first_name: "Dee" },
  form: { id: "form-1", name: "Give monthly" },
  interval: "monthly",
  donor_page_url: "https://giving.example.org/donor",
  ...patch,
});

const post = (token: string, payload: unknown, idem?: string) =>
  action({
    request: new Request("https://app.test/api/partner/v1/recurring", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        ...(idem !== undefined && { "idempotency-key": idem }),
      },
      body: JSON.stringify(payload),
    }),
    params: {},
    context: {},
  } as never);

const get = (token: string, id: string) =>
  read({
    request: new Request(`https://app.test/api/partner/v1/recurring/${id}`, {
      headers: { authorization: `Bearer ${token}` },
    }),
    params: { id },
    context: {},
  } as never);

const end = (token: string, id: string) =>
  cancel({
    request: new Request(
      `https://app.test/api/partner/v1/recurring/${id}/cancel`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      }
    ),
    params: { id },
    context: {},
  } as never);

describe("POST /api/partner/v1/recurring", () => {
  test("a card gift answers a pending recurring gift with a setup intent's secret, and reads back", async () => {
    const { key } = await seed();

    const res = await post(key.key, body());

    expect(res.status).toBe(200);
    const answer = await res.json();
    expect(answer).toEqual({
      id: expect.stringMatching(/^rec_/),
      amount_usd: body().amount,
      usd_per_unit: "1",
      customer_id: "cus_1",
      state: "pending",
      started_at: expect.any(String),
      client: { provider: "stripe", token: "seti_1_secret_x" },
    });
    // cards only: nothing else may confirm a gift made by card
    expect(si_create).toHaveBeenCalledExactlyOnceWith({
      customer: "cus_1",
      metadata: { order_id: expect.any(String) },
      payment_method_types: ["card"],
    });
    const [order] = await db().select().from(donations);
    expect(order!.frequency).toBe("monthly");

    const read_res = await get(key.key, answer.id);
    expect(read_res.status).toBe(200);
    expect(await read_res.json()).toEqual({
      id: answer.id,
      gift_id: "gift-1",
      customer_id: "cus_1",
      state: "pending",
      interval: "monthly",
      amount: body().amount,
      currency: "USD",
      next_charge_at: null,
      latest_payment_id: null,
      ended_at: null,
    });
  });

  /** offers gifts in yen for the rest of the test */
  const offer_yen = async () => {
    onTestFinished(async () => {
      upusd.mockImplementation(async () => 1);
      await db().delete(config);
      await db().delete(currency_rates);
    });
    const JPY = 161.87489999;
    await save_stripe_currencies(db() as never, ["usd", "jpy"]);
    await db()
      .insert(currency_rates)
      .values({ base_currency: "USD", rates: { USD: 1, JPY } });
    upusd.mockResolvedValue(JPY);
  };

  test("a gift in yen answers its first charge in usd, and reads back in yen", async () => {
    await offer_yen();
    const { key } = await seed();
    const sent = body({ currency: "JPY" });

    const answer = await (await post(key.key, sent)).json();

    expect(answer).toMatchObject({
      amount_usd: {
        gift: 1235,
        gift_fee_cover: 56,
        contribution: 0,
        contribution_fee_cover: 0,
      },
      usd_per_unit: "0.00617760999427197",
    });
    const [order] = await db().select().from(donations);
    expect(order).toMatchObject({ currency: "JPY", amount_base: 2000 });
    expect(await (await post(key.key, sent)).json()).toEqual(answer);
    expect(await (await get(key.key, answer.id)).json()).toMatchObject({
      amount: body().amount,
      currency: "JPY",
    });
  });

  test("a yen gift over what paypal bills at a time is 422 above_maximum, and makes nothing", async () => {
    await offer_yen();
    const { key } = await seed();
    const amount = { ...body().amount, gift: 100_000, gift_fee_cover: 0 };

    const res = await post(
      key.key,
      body({ method: "paypal", currency: "JPY", amount })
    );

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: "above_maximum",
      detail: "paypal takes at most 99999 JPY at a time on a recurring gift.",
    });
    expect(create_subscription).not.toHaveBeenCalled();
    expect(await db().select().from(donations)).toEqual([]);
  });

  test("the same gift_id again answers the same gift and sets up no second subscription", async () => {
    const { key } = await seed();

    const first = await (await post(key.key, body())).json();
    const again = await post(key.key, body());

    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
    expect(si_create).toHaveBeenCalledOnce();
    expect(await db().select().from(donations)).toHaveLength(1);
    expect(await db().select().from(partner_recurring)).toHaveLength(1);
  });

  test.each([
    ["another interval", { interval: "yearly" }],
    ["another amount", { amount: { ...body().amount, gift: 2500 } }],
    ["another donor page", { donor_page_url: "https://giving.example.org/x" }],
  ])(
    "the same gift_id with %s is a 409 and makes nothing",
    async (_, patch) => {
      const { key } = await seed();
      await post(key.key, body());

      const res = await post(key.key, body(patch));

      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("idempotency_conflict");
      expect(si_create).toHaveBeenCalledOnce();
      expect(await db().select().from(partner_recurring)).toHaveLength(1);
    }
  );

  test("a one-time payment's gift_id can't become a recurring gift", async () => {
    const { key } = await seed();
    await post(key.key, body());
    const { interval: _, donor_page_url: __, ...one_time } = body();
    const { action: pay } = await import("./payments");

    const res = await pay({
      request: new Request("https://app.test/api/partner/v1/payments", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${key.key}`,
        },
        body: JSON.stringify(one_time),
      }),
      params: {},
      context: {},
    } as never);

    expect(res.status).toBe(409);
  });

  test("an interval the method isn't offered at is 422 unsupported, and the gift_id stays free", async () => {
    const { key } = await seed();

    const res = await post(key.key, body({ interval: "yearly" }));

    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("unsupported");
    expect(si_create).not.toHaveBeenCalled();
    expect((await post(key.key, body())).status).toBe(200);
  });

  test("paypal answers the subscription the donor approves, which names the customer", async () => {
    const { key } = await seed();

    const res = await post(key.key, body({ method: "paypal" }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      customer_id: "I-SUB1",
      state: "pending",
      client: { provider: "paypal", token: "I-SUB1" },
    });
    // the site's amounts are in cents, paypal's in dollars
    expect(create_subscription.mock.calls[0]![0]).toMatchObject({
      plan_id: "P-MONTHLY",
      plan: {
        billing_cycles: [
          {
            pricing_scheme: {
              fixed_price: { currency_code: "USD", value: "20.90" },
            },
          },
        ],
      },
    });
  });

  test("the same Idempotency-Key and body replays the first gift with no second setup", async () => {
    const { key } = await seed();
    const first = await (await post(key.key, body(), "idem-1")).json();

    const res = await post(key.key, body(), "idem-1");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(first);
    expect(si_create).toHaveBeenCalledOnce();
  });

  test("the same Idempotency-Key on another gift_id or interval body is a conflict", async () => {
    const { key } = await seed();
    await post(key.key, body(), "idem-1");

    const other_gift = await post(
      key.key,
      body({ gift_id: "gift-2" }),
      "idem-1"
    );
    const other_body = await post(
      key.key,
      body({ donor_page_url: "https://giving.example.org/other" }),
      "idem-1"
    );

    expect(other_gift.status).toBe(409);
    expect((await other_gift.json()).code).toBe("idempotency_conflict");
    expect(other_body.status).toBe(409);
    expect(si_create).toHaveBeenCalledOnce();
  });

  test("saves donor.address on a recurring gift", async () => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({
        donor: {
          email: "Donor@Example.org",
          first_name: "Ada",
          last_name: "Lovelace",
          address: {
            street: "123 Main St, Apt 4",
            city: "Austin",
            state: "TX",
            postal_code: "78701",
            country: "United States",
          },
        },
      })
    );

    expect(res.status).toBe(200);
    const { id } = await res.json();
    const [rec] = await db()
      .select({ order_id: partner_recurring.order_id })
      .from(partner_recurring)
      .where(eq(partner_recurring.id, id));
    expect(rec).toBeDefined();
    const don = await donation_get(rec!.order_id);
    expect(don).toMatchObject({
      from_addr_street: "123 Main St, Apt 4",
      from_addr_city: "Austin",
      from_addr_state: "TX",
      from_addr_zip_code: "78701",
      from_addr_country: "United States",
    });
  });

  test("saves tribute.notify.message on a recurring gift", async () => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({
        tribute: {
          kind: "memory",
          honoree: "Rose Alvarez",
          notify: {
            name: "Mary Johnson",
            email: "mary@example.org",
            message: "  Every month in her memory.  ",
          },
        },
      })
    );

    expect(res.status).toBe(200);
    const { id } = await res.json();
    const [rec] = await db()
      .select({ order_id: partner_recurring.order_id })
      .from(partner_recurring)
      .where(eq(partner_recurring.id, id));
    expect(rec).toBeDefined();
    const [row] = await db()
      .select()
      .from(donation_tributes)
      .where(eq(donation_tributes.donation_id, rec!.order_id));
    expect(row).toMatchObject({
      name: "Rose Alvarez",
      notif_email: "mary@example.org",
      notif_fullname: "Mary Johnson",
      notif_msg: "Every month in her memory.",
    });
    expect((await donation_get(rec!.order_id))?.tribute).toEqual({
      full_name: "Rose Alvarez",
      notif: {
        to_email: "mary@example.org",
        to_fullname: "Mary Johnson",
        from_msg: "Every month in her memory.",
      },
    });
  });
});

describe("GET and cancel /api/partner/v1/recurring/{id}", () => {
  test("another key's recurring gift is 404 to read and to cancel, and stays live", async () => {
    const { key, other } = await seed();
    const { id } = await (await post(key.key, body())).json();

    const read_res = await get(other.key, id);
    const cancel_res = await end(other.key, id);

    expect(read_res.status).toBe(404);
    expect(cancel_res.status).toBe(404);
    expect(si_cancel).not.toHaveBeenCalled();
    expect((await (await get(key.key, id)).json()).state).toBe("pending");
  });

  test("a cancel ends the gift once: a repeat answers the same ended_at, and recurring.ended is written once", async () => {
    const { key, mine } = await seed();
    const { id } = await (await post(key.key, body())).json();

    const first = await end(key.key, id);
    const again = await end(key.key, id);

    expect(first.status).toBe(200);
    const ended = await first.json();
    expect(ended).toEqual({ id, ended_at: expect.any(String) });
    expect(await again.json()).toEqual(ended);
    // no subscription exists yet: the setup intent is what could make one
    expect(si_cancel).toHaveBeenCalledOnce();
    expect(si_cancel).toHaveBeenCalledWith("seti_1");
    expect((await (await get(key.key, id)).json()).state).toBe("ended");
    const events = (await events_of(db(), mine.id)).filter(
      (e) => e.type === "recurring.ended"
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.data).toMatchObject({
      id,
      state: "ended",
      ended_at: ended.ended_at,
      reason: "partner_cancelled",
    });
  });

  test("a cancel whose stop fails after the commit still answers ended, and a repeat re-sends the stop exactly once", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    si_cancel.mockRejectedValueOnce(new Error("socket hang up"));

    const first = await end(key.key, id);
    expect(first.status).toBe(200);
    const ended = await first.json();
    expect(si_cancel).toHaveBeenCalledOnce();
    const [held] = await db().select().from(partner_recurring);
    expect(held).toMatchObject({
      stop_kind: "stripe_setup_intent",
      stop_id: "seti_1",
      stop_attempts: 1,
      stop_confirmed_at: null,
    });

    const again = await end(key.key, id);
    expect(await again.json()).toEqual(ended);
    expect(si_cancel).toHaveBeenCalledTimes(2);
    const [done] = await db().select().from(partner_recurring);
    expect(done!.stop_confirmed_at).not.toBeNull();

    await end(key.key, id);
    expect(si_cancel).toHaveBeenCalledTimes(2);
  });

  test("a cancel of a billing subscription cancels it at stripe", async () => {
    const { key, mine } = await seed();
    const { id } = await (await post(key.key, body())).json();
    const [order] = await db().select().from(donations);
    await db().insert(subscriptions).values({
      id: "sub_1",
      interval: "month",
      interval_count: 1,
      next_billing: "2026-12-29T00:00:00.000Z",
      amount: 20.9,
      amount_usd: 20.9,
      currency: "USD",
      product_id: "prod_1",
      to_npo_id: mine.id,
      to_name: "npo",
      platform: "stripe",
      status: "active",
      from_id: "donor@example.org",
      created_at: "2026-11-29T00:00:00.000Z",
      updated_at: "2026-11-29T00:00:00.000Z",
    });
    await db()
      .update(donations)
      .set({ subscription_id: "sub_1" })
      .where(eq(donations.id, order!.id));

    expect((await end(key.key, id)).status).toBe(200);

    expect(si_cancel).not.toHaveBeenCalled();
    expect(sub_cancel).toHaveBeenCalledWith("sub_1", expect.anything());
    const [sub] = await db().select().from(subscriptions);
    expect(sub!.status).toBe("inactive");
    const [rec] = await db().select().from(partner_recurring);
    expect(rec!.stop_confirmed_at).not.toBeNull();
  });

  test("a cancel of a gift already charged clears its next charge and keeps its latest payment", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    await db().update(partner_recurring).set({
      state: "active",
      latest_payment_id: "pay_1",
      next_charge_at: "2026-12-29T00:00:00.000Z",
    });
    expect((await (await get(key.key, id)).json()).next_charge_at).toBe(
      "2026-12-29T00:00:00.000Z"
    );

    const ended = await (await end(key.key, id)).json();

    const [row] = await db().select().from(partner_recurring);
    expect(row!.next_charge_at).toBeNull();
    expect(row!.latest_payment_id).toBe("pay_1");
    expect(new Date(row!.ended_at!).toISOString()).toBe(ended.ended_at);
    expect(await (await get(key.key, id)).json()).toMatchObject({
      state: "ended",
      next_charge_at: null,
      latest_payment_id: "pay_1",
      ended_at: ended.ended_at,
    });
  });

  test("a cancel of an approved paypal gift before its first charge settles cancels it at paypal", async () => {
    const { key, mine } = await seed();
    const { id } = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    // the activation recorded the subscription; no charge has settled, so the
    // order names no subscription yet
    await db().insert(subscriptions).values({
      id: "I-SUB1",
      interval: "month",
      interval_count: 1,
      next_billing: "2026-11-29T00:05:00.000Z",
      amount: 20.9,
      amount_usd: 20.9,
      currency: "USD",
      product_id: "P-MONTHLY",
      to_npo_id: mine.id,
      to_name: "npo",
      platform: "paypal",
      status: "active",
      from_id: "donor@example.org",
      created_at: "2026-11-29T00:00:00.000Z",
      updated_at: "2026-11-29T00:00:00.000Z",
    });

    expect((await end(key.key, id)).status).toBe(200);

    expect(cancel_subscription).toHaveBeenCalledOnce();
    expect(cancel_subscription.mock.calls[0]![0]).toBe("I-SUB1");
    expect(si_cancel).not.toHaveBeenCalled();
    const [sub] = await db().select().from(subscriptions);
    expect(sub!.status).toBe("inactive");
  });

  test("a cancel of a paypal gift still awaiting approval holds paypal's cancel for when it is approved", async () => {
    const { key } = await seed();
    const { id } = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    cancel_subscription.mockRejectedValueOnce(new Error("paypal down"));

    expect((await end(key.key, id)).status).toBe(200);

    expect(cancel_subscription.mock.calls[0]![0]).toBe("I-SUB1");
    const [rec] = await db().select().from(partner_recurring);
    expect(rec).toMatchObject({
      stop_kind: "paypal_subscription",
      stop_id: "I-SUB1",
      stop_confirmed_at: null,
    });

    // the cron, once it is due
    await db()
      .update(partner_recurring)
      .set({ stop_next_at: new Date(Date.now() - 1000).toISOString() });
    expect(await retry_stops(db() as never)).toBe(1);
    expect(cancel_subscription).toHaveBeenCalledTimes(2);
  });
});

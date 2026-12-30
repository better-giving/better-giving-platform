import { PayPalApiError } from "@better-giving/paypal";
import {
  afterAll,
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
const paypal = vi.hoisted(() => ({
  create_order: vi.fn(),
  create_subscription: vi.fn(),
  get_order: vi.fn(),
  get_subscription: vi.fn(),
}));
const report_error = vi.hoisted(() => vi.fn());

vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));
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
vi.mock("@/errors/report", () => ({ report_error, report_degraded: vi.fn() }));
vi.mock("$/kit/paypal", () => ({ paypal }));
vi.mock("$/unit-per-usd", () => ({ unit_per_usd: async () => 1 }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { donations } = await import("$/pg/schema/donation");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { partner_keys, partner_payments, partner_recurring, partner_tenants } =
  await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { mint_key } = await import("$/partner/keys");
const { action: create_payment } = await import("./payments");
const { action: create_recurring } = await import("./recurring");
const { loader } = await import("./paypal-approvals.$token");

type Db = Parameters<typeof mint_key>[0];
const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.resetAllMocks();
  paypal.create_order.mockResolvedValue({ id: "ORDER-1" });
  paypal.create_subscription.mockResolvedValue({ id: "I-SUB1" });
  await db().delete(partner_recurring);
  await db().delete(partner_payments);
  await db().delete(donations);
  await db().delete(rate_limit_windows);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(npos);
  await db().delete(user);
});

/** two nonprofits' keys */
const seed = async () => {
  const staff = (await seed_user(db(), "ada@test.com"))!;
  const key_of = async (registration_number: string) => {
    const npo = (await seed_npo(db(), { registration_number }))!;
    const { key } = await mint_key(db() as unknown as Db, {
      npo_id: npo.id,
      minted_by: staff.id,
    });
    return key;
  };
  return { key: await key_of("EIN-MINE"), other: await key_of("EIN-THEM") };
};

const PLAN = {
  interval: "monthly",
  donor_page_url: "https://giving.example.org/donor",
};

/** makes a gift, and answers its `client.token` */
const give = async (key: string, method: string, plan?: typeof PLAN) => {
  const res = await (plan ? create_recurring : create_payment)({
    request: new Request("https://app.test/api/partner/v1/payments", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        gift_id: "gift-1",
        amount: {
          gift: 5000,
          gift_fee_cover: 0,
          contribution: 0,
          contribution_fee_cover: 0,
        },
        currency: "USD",
        method,
        contribution_offered: false,
        deployment_origin: "https://giving.example.org",
        donor: { email: "donor@example.org", first_name: "Dee" },
        form: { id: "form-1", name: "Give" },
        ...plan,
      }),
    }),
    params: {},
    context: {},
  } as never);
  expect(res.status).toBe(200);
  return (await res.json()).client.token as string;
};

const ask = (key: string, token: string) =>
  loader({
    request: new Request(
      `https://app.test/api/partner/v1/paypal-approvals/${token}`,
      { headers: { authorization: `Bearer ${key}` } }
    ),
    params: { token },
    context: {},
  });

describe("GET /api/partner/v1/paypal-approvals/{token}", () => {
  test.each([
    ["venmo", "CREATED", "unapproved"],
    ["paypal", "PAYER_ACTION_REQUIRED", "unapproved"],
    ["paypal", "VOIDED", "unapproved"],
    ["paypal", "APPROVED", "approved"],
    ["paypal", "COMPLETED", "approved"],
  ])("a %s order paypal calls %s is %s", async (method, status, state) => {
    const { key } = await seed();
    const token = await give(key, method);
    paypal.get_order.mockResolvedValue({ status });

    const res = await ask(key, token);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ state });
    expect(paypal.get_order).toHaveBeenCalledExactlyOnceWith("ORDER-1");
  });

  test.each([
    ["APPROVAL_PENDING", "unapproved"],
    ["APPROVED", "unapproved"],
    ["ACTIVE", "approved"],
    ["SUSPENDED", "approved"],
  ])("a subscription paypal calls %s is %s", async (status, state) => {
    const { key } = await seed();
    const token = await give(key, "paypal", PLAN);
    paypal.get_subscription.mockResolvedValue({ status });

    const res = await ask(key, token);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state });
    expect(paypal.get_subscription).toHaveBeenCalledExactlyOnceWith("I-SUB1");
  });

  // the site offers the form again on `declined`: an order that collected
  // anything must never read as one
  test.each([
    ["no capture", "APPROVED", "declined", []],
    // paypal can ask for another way to pay instead of declining
    ["no capture", "PAYER_ACTION_REQUIRED", "declined", []],
    ["a declined capture", "COMPLETED", "declined", ["DECLINED"]],
    ["a failed capture", "COMPLETED", "declined", ["FAILED"]],
    [
      "a completed capture after a declined one",
      "COMPLETED",
      "approved",
      ["DECLINED", "COMPLETED"],
    ],
    ["a capture paypal holds", "COMPLETED", "approved", ["PENDING"]],
    ["a refunded capture", "COMPLETED", "approved", ["REFUNDED"]],
  ])(
    "a failed gift whose order has %s (%s) is %s",
    async (_, status, state, captures) => {
      const { key } = await seed();
      const token = await give(key, "paypal");
      await db().update(donations).set({ status: "failed" });
      paypal.get_order.mockResolvedValue({
        status,
        purchase_units: [
          captures.length > 0
            ? { payments: { captures: captures.map((status) => ({ status })) } }
            : {},
        ],
      });

      const res = await ask(key, token);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ state });
    }
  );

  test("a failed gift whose order has a capture with no status is approved", async () => {
    const { key } = await seed();
    const token = await give(key, "paypal");
    await db().update(donations).set({ status: "failed" });
    paypal.get_order.mockResolvedValue({
      status: "COMPLETED",
      purchase_units: [{ payments: { captures: [{}] } }],
    });

    const res = await ask(key, token);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "approved" });
  });

  test("a failed gift is a 503, never declined, when paypal no longer has the order", async () => {
    const { key } = await seed();
    const token = await give(key, "paypal");
    await db().update(donations).set({ status: "failed" });
    paypal.get_order.mockRejectedValue(
      new PayPalApiError("get order", 404, "{}")
    );

    const res = await ask(key, token);

    expect([res.status, (await res.json()).code]).toEqual([
      503,
      "provider_error",
    ]);
  });

  test("a gift already paid is approved, though paypal no longer has its order", async () => {
    const { key } = await seed();
    const token = await give(key, "paypal");
    await db().update(donations).set({ status: "settled" });
    paypal.get_order.mockRejectedValue(
      new PayPalApiError("get order", 404, "{}")
    );

    const res = await ask(key, token);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "approved" });
    expect(paypal.get_order).not.toHaveBeenCalled();
  });

  test("a token that is not one of the site's own paypal gifts is 404", async () => {
    const { key, other } = await seed();
    const token = await give(key, "paypal");

    for (const [k, t] of [
      [other, token],
      [key, "ORDER-X"],
    ] as const) {
      const res = await ask(k, t);
      expect([res.status, (await res.json()).code]).toEqual([404, "not_found"]);
    }
  });

  // nothing but the method keeps a card or daf gift's token from being sent to
  // paypal
  test("a token of the site's own gift by another method is 404, without asking paypal", async () => {
    const { key } = await seed();
    const token = await give(key, "paypal");
    await db().update(partner_payments).set({ method: "card" });

    const res = await ask(key, token);

    expect([res.status, (await res.json()).code]).toEqual([404, "not_found"]);
    expect(paypal.get_order).not.toHaveBeenCalled();
  });

  // the site offers the form again on `unapproved`: a donor who did approve
  // would then pay twice
  test.each([
    ["no longer has the order", new PayPalApiError("get order", 404, "{}"), 0],
    [
      "no longer has our access-token address",
      new PayPalApiError("get access token", 404, "{}"),
      1,
    ],
    [
      "refuses our credentials",
      new PayPalApiError("get access token", 401, ""),
      1,
    ],
    ["times out", new DOMException("timed out", "TimeoutError"), 0],
    // the Worker runtime's error, with no `code` or `cause`
    ["drops the connection", new Error("Network connection lost."), 1],
  ])(
    "when paypal %s it is a 503 to ask again",
    async (_, failure, reported) => {
      const { key } = await seed();
      const token = await give(key, "paypal");
      paypal.get_order.mockRejectedValue(failure);

      const res = await ask(key, token);

      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("5");
      expect((await res.json()).code).toBe("provider_error");
      expect(report_error).toHaveBeenCalledTimes(reported);
    }
  );
});

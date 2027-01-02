import { ChariotError } from "@better-giving/chariot";
import { PayPalApiError } from "@better-giving/paypal";
import { eq, inArray } from "drizzle-orm";
import Stripe from "stripe";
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
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const pi_create = vi.hoisted(() => vi.fn());
const create_order = vi.hoisted(() => vi.fn());
const get_order = vi.hoisted(() => vi.fn());
const customer_with_currency = vi.hoisted(() => vi.fn(async () => "cus_1"));
const create_grant = vi.hoisted(() => vi.fn());

// readiness pushes the `availability.changed` it writes on a tenant's first
// read: an unmocked queue would make the first request wait on the network
// (or fail on the missing qstash env) before it claims the gift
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
const report_error = vi.hoisted(() => vi.fn());
const report_degraded = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({
  report_error,
  report_degraded,
}));
vi.mock("$/kit/stripe", () => ({
  stripe: { paymentIntents: { create: pi_create } },
}));
vi.mock("$/kit/paypal", () => ({ paypal: { create_order, get_order } }));
vi.mock("$/kit/chariot", () => ({ chariot: { create_grant } }));
const send_email = vi.hoisted(() =>
  vi.fn(async (_mail: { to: string[] }) => ({ id: "mail-1" }))
);
vi.mock("$/email", () => ({ send_email_or_throw: send_email }));
const upusd = vi.hoisted(() => vi.fn(async (_: string) => 1));
vi.mock("$/unit-per-usd", () => ({ unit_per_usd: upusd }));
vi.mock("$/donation-intents/stripe/customer-with-currency", () => ({
  customer_with_currency,
}));
vi.mock("$/donation-intents/stripe/descriptor-suffix", () => ({
  npo_descriptor_suffix: async () => undefined,
}));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { donation_recipients, donation_tributes, donations } =
  await import("$/pg/schema/donation");
const { dists } = await import("$/pg/schema/dist");
const { user } = await import("$/pg/schema/auth");
const { campaigns } = await import("$/pg/schema/campaign");
const { programs } = await import("$/pg/schema/program");
const { npos } = await import("$/pg/schema/npo");
const { partner_keys, partner_payments, partner_tenants } =
  await import("$/pg/schema/partner");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { config, currency_rates } = await import("$/pg/schema/country");
const { save_stripe_currencies } = await import("$/partner/currencies");
const { mint_key } = await import("$/partner/keys");
const { events_of } = await import("$/__tests__/fixtures/partner");
const { DONOR_IP_QUOTA, fingerprint_of } = await import("../partner/payments");
const { partner_donation_of_grant } = await import("$/partner/grant-donation");
const { partner_gift_url } = await import("$/pg/queries/partner-payment");
const { donation_get } = await import("$/pg/queries/donation");
const { action } = await import("./payments");
const { loader: read } = await import("./payments.$id");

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
  get_order.mockReset();
  pi_create.mockResolvedValue({ client_secret: "pi_1_secret_x" });
  create_order.mockResolvedValue({ id: "ORDER-1" });
  create_grant.mockImplementation(async () => ({
    id: "grant_1",
    amount: 5000,
    // a partner's connect element carries no metadata: no payment exists yet
  }));
  await db().delete(partner_payments);
  await db().delete(dists);
  await db().delete(donations);
  await db().delete(campaigns);
  await db().delete(programs);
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
    donate_methods: ["stripe", "stripe_bank", "daf"],
  }))!;
  const theirs = (await seed_npo(db(), {
    registration_number: "EIN-THEM",
    donate_methods: ["stripe"],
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
    gift: 5000,
    gift_fee_cover: 150,
    contribution: 750,
    contribution_fee_cover: 30,
  },
  currency: "USD",
  method: "card",
  contribution_offered: true,
  deployment_origin: "https://giving.example.org",
  donor: { email: "Donor@Example.org", first_name: "Dee" },
  form: { id: "form-1", name: "Give" },
  ...patch,
});

const post = (token: string | null, payload: unknown) =>
  action({
    request: new Request("https://app.test/api/partner/v1/payments", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
    }),
    params: {},
    context: {},
  } as never);

const get = (token: string, id: string) =>
  read({
    request: new Request(`https://app.test/api/partner/v1/payments/${id}`, {
      headers: { authorization: `Bearer ${token}` },
    }),
    params: { id },
    context: {},
  } as never);

const donation_rows = () => db().select().from(donations);

describe("POST /api/partner/v1/payments", () => {
  test.each(["card", "apple_pay", "google_pay", "ach"])(
    "%s answers a stripe client secret",
    async (method) => {
      const { key } = await seed();

      const res = await post(key.key, body({ method }));

      expect(res.status).toBe(200);
      const answer = await res.json();
      expect(answer).toEqual({
        id: expect.any(String),
        amount_usd: body().amount,
        usd_per_unit: "1",
        client: { provider: "stripe", token: "pi_1_secret_x" },
      });
      // the sum as sent: 5000 + 150 + 750 + 30 cents
      expect(pi_create.mock.calls[0]![0].amount).toBe(5930);
      const [row] = await donation_rows();
      expect(row!.id).toBe(answer.id);
    }
  );

  test.each(["paypal", "venmo"])(
    "%s answers the paypal order id",
    async (m) => {
      const { key } = await seed();

      const res = await post(key.key, body({ method: m }));

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        id: expect.any(String),
        amount_usd: body().amount,
        usd_per_unit: "1",
        client: { provider: "paypal", token: "ORDER-1" },
      });
      expect(create_order).toHaveBeenCalledTimes(1);
      expect(create_order.mock.calls[0]![0].payment_source).toStrictEqual(
        m === "venmo"
          ? {
              venmo: {
                experience_context: {
                  shipping_preference: "NO_SHIPPING",
                },
              },
            }
          : {
              paypal: {
                experience_context: {
                  shipping_preference: "NO_SHIPPING",
                  user_action: "PAY_NOW",
                },
              },
            }
      );
      expect(await donation_rows()).toHaveLength(1);
      // the donation row is `paypal` for both, as at checkout: the capture
      // names venmo. the site's own record keeps the method it asked for
      const [held] = await db()
        .select({ method: partner_payments.method })
        .from(partner_payments);
      expect(held!.method).toBe(m);
    }
  );

  test("daf answers the payment id as the token, from the authorized session", async () => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({
        method: "daf",
        amount: {
          gift: 5000,
          gift_fee_cover: 0,
          contribution: 0,
          contribution_fee_cover: 0,
        },
        authorized_session_id: "wf_session_1",
      })
    );

    expect(res.status).toBe(200);
    const answer = await res.json();
    expect(answer.client).toEqual({ provider: "chariot", token: answer.id });
    expect(create_grant).toHaveBeenCalledWith({
      workflowSessionId: "wf_session_1",
      amount: 5000,
    });
    // the grant is how its webhook finds this payment's donation
    expect(await partner_donation_of_grant(db() as never, "grant_1")).toBe(
      answer.id
    );
    expect(
      await partner_donation_of_grant(db() as never, "grant_x")
    ).toBeNull();
  });

  const daf = (gift_id: string, session: string) =>
    body({
      gift_id,
      method: "daf",
      amount: {
        gift: 5000,
        gift_fee_cover: 0,
        contribution: 0,
        contribution_fee_cover: 0,
      },
      authorized_session_id: session,
    });

  test("the payment id is the server's, whatever the grant's metadata names", async () => {
    const { key } = await seed();
    create_grant.mockResolvedValue({
      id: "grant_1",
      amount: 5000,
      metadata: { don_id: "chosen-by-the-browser" },
    });

    const { id } = await (await post(key.key, daf("g-1", "wf_1"))).json();

    expect(id).not.toBe("chosen-by-the-browser");
    expect(await partner_donation_of_grant(db() as never, "grant_1")).toBe(id);
  });

  test("a new gift on an authorization whose payment isn't recorded yet is told to wait, not that it is used", async () => {
    const { key } = await seed();
    create_grant.mockRejectedValueOnce(new Error("chariot is down"));
    expect((await post(key.key, daf("g-1", "wf_1"))).status).toBe(500);

    const res = await post(key.key, daf("g-2", "wf_1"));

    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("120");
  });

  test("a second gift on an authorization that already paid is refused before any grant is made", async () => {
    const { key } = await seed();
    const first = await (await post(key.key, daf("g-1", "wf_1"))).json();
    create_grant.mockClear();

    const res = await post(key.key, daf("g-2", "wf_1"));

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_request");
    expect(create_grant).not.toHaveBeenCalled();
    expect(await donation_rows()).toHaveLength(1);
    expect(await partner_donation_of_grant(db() as never, "grant_1")).toBe(
      first.id
    );
    // the refused gift id stays free
    create_grant.mockResolvedValue({ id: "grant_2", amount: 5000 });
    expect((await post(key.key, daf("g-2", "wf_2"))).status).toBe(200);
  });

  test("the webhook's way back also finds a payment by its authorization when the grant was never linked", async () => {
    const { key } = await seed();
    await post(key.key, daf("g-1", "wf_1"));
    await db().update(partner_payments).set({ grant_id: null });
    const [row] = await db().select().from(partner_payments);

    expect(
      await partner_donation_of_grant(db() as never, "grant_1", "wf_1")
    ).toBe(row!.donation_id);
    expect(
      await partner_donation_of_grant(db() as never, "grant_1", "wf_other")
    ).toBeNull();
  });

  test("a repeat is answered from the record after the nonprofit turned the rail off", async () => {
    const { key } = await seed();
    const first = await (await post(key.key, body())).json();
    await db()
      .update(npos)
      .set({ donate_methods: ["daf"] })
      .where(eq(npos.registration_number, "EIN-MINE"));

    const again = await post(key.key, body());

    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
  });

  test("a grant chariot is still processing is a retryable 503 provider_error, and the claim holds until it goes stale", async () => {
    const { key } = await seed();
    create_grant.mockRejectedValueOnce(new ChariotError(409, "{}", null));

    const res = await post(key.key, daf("g-1", "wf_1"));

    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("provider_error");
    // the outcome is unknown, so the claim holds until it goes stale; the
    // retry then takes it over under the same payment id
    const [held] = await db().select().from(partner_payments);
    const waiting = await post(key.key, daf("g-1", "wf_1"));
    expect(waiting.status).toBe(503);
    expect(waiting.headers.get("retry-after")).toBe("120");
    await stale("g-1");
    const retry = await post(key.key, daf("g-1", "wf_1"));
    expect(retry.status).toBe(200);
    expect((await retry.json()).id).toBe(held!.donation_id);
  });

  const stale = (gift_id = "gift-1") =>
    db()
      .update(partner_payments)
      .set({ claimed_at: new Date(Date.now() - 3 * 60_000).toISOString() })
      .where(eq(partner_payments.gift_id, gift_id));

  test("a request that lost its claim to a takeover can't release or overwrite the winner's row", async () => {
    const { key } = await seed();
    let fail!: (e: Error) => void;
    pi_create.mockImplementationOnce(
      () => new Promise((_, reject) => (fail = reject))
    );
    const first = post(key.key, body());
    await vi.waitFor(async () => {
      expect(await db().select().from(partner_payments)).toHaveLength(1);
      expect(pi_create).toHaveBeenCalledTimes(1);
    });
    await stale();

    const second = await post(key.key, body());
    expect(second.status).toBe(200);
    const winner = await second.json();
    fail(new Error("processor down"));
    expect((await first).status).toBe(500);

    const [row] = await db().select().from(partner_payments);
    expect(row!.donation_id).toBe(winner.id);
    expect(row!.response).toEqual({ id: winner.id, client: winner.client });
    // the loser's failure must not close the donation the winner is using
    const [don] = await db()
      .select()
      .from(donations)
      .where(eq(donations.id, winner.id));
    expect(don!.status).toBe("created");
  });

  test("a daf retry after a request died takes over its claim and keeps its payment id", async () => {
    const { key, mine } = await seed();
    const payload = daf("g-1", "wf_1");
    const minted = crypto.randomUUID();
    await db()
      .insert(partner_payments)
      .values({
        npo_id: mine.id,
        gift_id: "g-1",
        fingerprint: fingerprint_of(payload as never),
        method: "daf",
        currency: "USD",
        amount: payload.amount,
        attribution: {
          form: { id: "form-1", name: "Give" },
          contribution_offered: true,
          deployment_origin: "https://giving.example.org",
        },
        claim_id: "dead",
        donation_id: minted,
      });
    await stale("g-1");

    const res = await post(key.key, payload);

    expect(res.status).toBe(200);
    expect((await res.json()).id).toBe(minted);
  });

  test("a paypal order voided after an hour is replaced under the same gift_id and emits payment.expired for the old payment", async () => {
    const { key, mine } = await seed();
    const first = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockResolvedValue({ status: "VOIDED" });
    create_order.mockResolvedValue({ id: "ORDER-2" });

    const again = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();

    expect(again.client.token).toBe("ORDER-2");
    expect(again.id).not.toBe(first.id);
    const old = await db()
      .select()
      .from(donations)
      .where(eq(donations.id, first.id));
    expect(old[0]!.status).toBe("expired");
    const told = (await events_of(db(), mine.id)).filter((e) =>
      e.type.startsWith("payment.")
    );
    expect(told).toEqual([
      expect.objectContaining({
        type: "payment.expired",
        data: expect.objectContaining({
          id: first.id,
          gift_id: "gift-1",
          status: "cancelled",
          reason: "order_voided",
        }),
      }),
    ]);
  });

  test("a refused repeat leaves a voided paypal order's payment as it was", async () => {
    const { key } = await seed();
    const first = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockResolvedValue({ status: "VOIDED" });
    await db()
      .update(npos)
      .set({ donate_methods: ["daf"] })
      .where(eq(npos.registration_number, "EIN-MINE"));

    const res = await post(key.key, body({ method: "paypal" }));

    expect(res.status).toBe(422);
    const [row] = await db().select().from(partner_payments);
    expect(row!.donation_id).toBe(first.id);
    const [don] = await db()
      .select()
      .from(donations)
      .where(eq(donations.id, first.id));
    expect(don!.status).toBe("created");
  });

  // its donor may still approve it: a second order could be paid as well
  test("a paypal order is replayed after an hour while paypal can't be asked about it", async () => {
    const { key } = await seed();
    const first = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockRejectedValue(new PayPalApiError("get order", 503, "{}"));

    expect(
      await (await post(key.key, body({ method: "paypal" }))).json()
    ).toEqual(first);
    expect(create_order).toHaveBeenCalledTimes(1);
  });

  // only the lookup's own 404 releases the gift id: this one never reached
  // the lookup, so the order may still be payable, and the failure is ours
  test("a paypal order is replayed after an hour when the token call before asking paypal 404s, and the failure is reported", async () => {
    const { key } = await seed();
    const first = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockRejectedValue(
      new PayPalApiError("get access token", 404, "{}")
    );

    expect(
      await (await post(key.key, body({ method: "paypal" }))).json()
    ).toEqual(first);
    expect(create_order).toHaveBeenCalledTimes(1);
    expect(report_error).toHaveBeenCalled();
  });

  test("a paypal order paid while paypal is asked about it keeps its answer", async () => {
    const { key } = await seed();
    const first = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockImplementation(async () => {
      await db()
        .update(donations)
        .set({ status: "settled" })
        .where(eq(donations.id, first.id));
      throw new PayPalApiError("get order", 404, "{}");
    });

    expect(
      await (await post(key.key, body({ method: "paypal" }))).json()
    ).toEqual(first);
    expect(create_order).toHaveBeenCalledTimes(1);
  });

  test("a paypal order paypal no longer has is replaced under the same gift_id", async () => {
    const { key } = await seed();
    await post(key.key, body({ method: "paypal" }));
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockRejectedValue(new PayPalApiError("get order", 404, "{}"));
    create_order.mockResolvedValue({ id: "ORDER-2" });

    const again = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();

    expect(again.client.token).toBe("ORDER-2");
  });

  // the webhook closes the donation of an approved order it finds dead, or
  // whose capture paypal refuses, never captures that order after, and has told
  // the site already
  test.each([
    ["expired", "cancelled"],
    ["failed", "failed"],
  ] as const)(
    "a paypal order whose donation the webhook %s is replaced at once under the same gift_id, telling the site nothing more, and its payment reads %s",
    async (status, reads) => {
      const { key, mine } = await seed();
      const first = await (
        await post(key.key, body({ method: "paypal" }))
      ).json();
      await db()
        .update(donations)
        .set({ status })
        .where(eq(donations.id, first.id));
      create_order.mockResolvedValue({ id: "ORDER-2" });

      const again = await (
        await post(key.key, body({ method: "paypal" }))
      ).json();

      expect(again.client.token).toBe("ORDER-2");
      expect(again.id).not.toBe(first.id);
      expect(get_order).not.toHaveBeenCalled();
      const told = (await events_of(db(), mine.id)).filter((e) =>
        e.type.startsWith("payment.")
      );
      expect(told).toEqual([]);
      expect((await (await get(key.key, first.id)).json()).status).toBe(reads);
    }
  );

  test("a paypal order whose donation is already paid is replayed without asking paypal", async () => {
    const { key } = await seed();
    const first = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    await db()
      .update(donations)
      .set({ status: "settled" })
      .where(eq(donations.id, first.id));
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockResolvedValue({ status: "VOIDED" });

    expect(
      await (await post(key.key, body({ method: "paypal" }))).json()
    ).toEqual(first);
    expect(get_order).not.toHaveBeenCalled();
  });

  test("a young paypal order is replayed without asking paypal", async () => {
    const { key } = await seed();
    const first = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    get_order.mockResolvedValue({ status: "VOIDED" });

    expect(
      await (await post(key.key, body({ method: "paypal" }))).json()
    ).toEqual(first);
    expect(get_order).not.toHaveBeenCalled();
  });

  test("an old stripe payment is replayed without asking paypal, even if paypal would say voided", async () => {
    const { key } = await seed();
    const first = await (await post(key.key, body())).json();
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockResolvedValue({ status: "VOIDED" });

    expect(await (await post(key.key, body())).json()).toEqual(first);
    expect(get_order).not.toHaveBeenCalled();
  });

  test("a stripe intent is made under a key from the payment id, so a retry finds the same intent", async () => {
    const { key } = await seed();

    const { id } = await (await post(key.key, body())).json();

    expect(pi_create.mock.calls[0]![1]).toEqual({
      idempotencyKey: `partner-pi-${id}`,
    });
  });

  test("a request that is still young holds its gift_id: the same request is told to retry", async () => {
    const { key, mine } = await seed();
    const payload = body();
    await db()
      .insert(partner_payments)
      .values({
        npo_id: mine.id,
        gift_id: "gift-1",
        fingerprint: fingerprint_of(payload as never),
        method: "card",
        currency: "USD",
        amount: payload.amount,
        attribution: {
          form: { id: "form-1", name: "Give" },
          contribution_offered: true,
          deployment_origin: "https://giving.example.org",
        },
        claim_id: "live",
        donation_id: crypto.randomUUID(),
      });

    const res = await post(key.key, payload);

    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("120");
    expect((await res.json()).code).toBe("provider_error");
    expect(pi_create).not.toHaveBeenCalled();
  });

  test("a retry on another authorization is a conflict, not a second grant", async () => {
    const { key } = await seed();
    await post(key.key, daf("g-1", "wf_1"));
    create_grant.mockClear();

    const res = await post(key.key, daf("g-1", "wf_2"));

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("idempotency_conflict");
    expect(create_grant).not.toHaveBeenCalled();
  });

  test("an authorization made for another amount is refused and records nothing", async () => {
    const { key } = await seed();
    create_grant.mockResolvedValue({ id: "grant_9", amount: 1200 });

    const res = await post(key.key, daf("g-1", "wf_1"));

    expect(res.status).toBe(400);
    // the row written ahead of the grant is closed, and the gift id is free
    expect((await donation_rows()).map((r) => r.status)).toEqual(["failed"]);
    expect(await db().select().from(partner_payments)).toHaveLength(0);
  });

  test("a paypal gift paid meanwhile is replayed, not reissued, whatever paypal now says", async () => {
    const { key } = await seed();
    const first = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    await db()
      .update(donations)
      .set({ status: "settled" })
      .where(eq(donations.id, first.id));
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockRejectedValue(new PayPalApiError("get order", 404, "{}"));

    expect(
      await (await post(key.key, body({ method: "paypal" }))).json()
    ).toEqual(first);
    expect(create_order).toHaveBeenCalledTimes(1);
  });

  test("a retry after a stripe request died takes over the claim and reuses its donation and keys", async () => {
    const { key } = await seed();
    const first = await (await post(key.key, body())).json();
    // the process died before the answer was recorded
    await db().update(partner_payments).set({ response: null });
    await stale();

    const retry = await (await post(key.key, body())).json();

    expect(retry.id).toBe(first.id);
    expect(await donation_rows()).toHaveLength(1);
    expect(pi_create).toHaveBeenCalledTimes(2);
    expect(pi_create.mock.calls[1]![1]).toEqual({
      idempotencyKey: `partner-pi-${first.id}`,
    });
    expect(pi_create.mock.calls[1]![0].metadata).toEqual({
      order_id: first.id,
    });
  });

  test("a stripe refusal closes its unpaid donation and frees the gift_id", async () => {
    const { key } = await seed();
    pi_create.mockRejectedValueOnce(
      Object.assign(
        new Stripe.errors.StripeInvalidRequestError({
          type: "invalid_request_error",
          message: "x",
          code: "amount_too_large",
        } as never),
        {}
      )
    );

    const res = await post(key.key, body());

    expect(res.status).toBe(422);
    expect((await donation_rows())[0]!.status).toBe("failed");
    expect(await db().select().from(partner_payments)).toHaveLength(0);
    expect((await post(key.key, body())).status).toBe(200);
  });

  test("a stripe retry's customer is keyed by the payment id too", async () => {
    const { key } = await seed();

    const { id } = await (await post(key.key, body())).json();

    expect(customer_with_currency).toHaveBeenCalledWith(
      "USD",
      "donor@example.org",
      `partner-cus-${id}`
    );
  });

  test("a daf row is written before its grant, under the session, and links the grant after", async () => {
    const { key } = await seed();
    let seen: { status: string; via_extra: string | null }[] = [];
    create_grant.mockImplementationOnce(async () => {
      seen = await donation_rows();
      return { id: "grant_1", amount: 5000 };
    });

    const { id } = await (await post(key.key, daf("g-1", "wf_1"))).json();

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ status: "intent", via_extra: "wf_1" });
    const [row] = await db()
      .select()
      .from(donations)
      .where(eq(donations.id, id));
    expect(row!.via_extra).toBe("grant_1");
  });

  test("a new gift takes over a stale unrecorded authorization and keeps its donation", async () => {
    const { key } = await seed();
    create_grant.mockRejectedValueOnce(new Error("lost the reply"));
    expect((await post(key.key, daf("g-1", "wf_1"))).status).toBe(500);
    const [first] = await donation_rows();
    await stale("g-1");

    const res = await post(key.key, daf("g-2", "wf_1"));

    expect(res.status).toBe(200);
    expect((await res.json()).id).toBe(first!.id);
    expect(await donation_rows()).toHaveLength(1);
    const rows = await db().select().from(partner_payments);
    expect(rows.map((r) => r.gift_id)).toEqual(["g-2"]);
  });

  test("a grant another donation already records is refused, and nothing is linked", async () => {
    const { key, other } = await seed();
    await post(key.key, daf("g-1", "wf_1"));
    await db()
      .update(npos)
      .set({ donate_methods: ["daf"] })
      .where(eq(npos.registration_number, "EIN-THEM"));
    create_grant.mockResolvedValue({ id: "grant_1", amount: 5000 });

    const res = await post(other.key, daf("g-9", "wf_2"));

    expect(res.status).toBe(400);
    expect(
      await partner_donation_of_grant(db() as never, "grant_1")
    ).not.toBeNull();
    expect(
      (await donation_rows()).filter((r) => r.status === "failed")
    ).toHaveLength(1);
  });

  test("a stripe retry sends the customer and suffix its first attempt chose", async () => {
    const { key } = await seed();
    const first = await (await post(key.key, body())).json();
    const [held] = await db().select().from(partner_payments);
    expect(held!.provider_state).toEqual({
      customer_id: "cus_1",
      descriptor_suffix: null,
    });
    customer_with_currency.mockResolvedValue("cus_2");
    await db().update(partner_payments).set({ response: null });
    await stale();

    const retry = await (await post(key.key, body())).json();

    expect(retry.id).toBe(first.id);
    expect(customer_with_currency).toHaveBeenCalledTimes(1);
    expect(pi_create.mock.calls[1]![0].customer).toBe("cus_1");
  });

  test("a stripe 5xx releases the claim and closes its row, so the retry runs under new keys, not the cached failure's", async () => {
    const { key } = await seed();
    pi_create.mockRejectedValueOnce(
      new Stripe.errors.StripeAPIError({
        message: "slow",
        type: "api_error",
        statusCode: 500,
      } as never)
    );

    const res = await post(key.key, body());

    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect(await db().select().from(partner_payments)).toHaveLength(0);
    const [failed] = await donation_rows();
    expect(failed!.status).toBe("failed");

    const retry = await (await post(key.key, body())).json();

    expect(retry.id).not.toBe(failed!.id);
    expect(pi_create.mock.calls[1]![1]).toEqual({
      idempotencyKey: `partner-pi-${retry.id}`,
    });
  });

  test.each([
    [
      "connection error",
      () =>
        new Stripe.errors.StripeConnectionError({
          message: "reset",
          type: "api_connection_error",
        } as never),
    ],
    [
      "rate limit",
      () =>
        new Stripe.errors.StripeRateLimitError({
          message: "slow down",
          type: "rate_limit_error",
          statusCode: 429,
        } as never),
    ],
    [
      "409 key in use",
      () =>
        new Stripe.errors.StripeAPIError({
          message: "in use",
          type: "api_error",
          statusCode: 409,
        } as never),
    ],
  ])(
    "a stripe %s keeps the claim and the retry reuses its keys",
    async (_, err) => {
      const { key } = await seed();
      pi_create.mockRejectedValueOnce(err());

      const res = await post(key.key, body());

      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("120");
      const [held] = await db().select().from(partner_payments);
      await stale();

      const retry = await (await post(key.key, body())).json();

      expect(retry.id).toBe(held!.donation_id);
      expect(pi_create.mock.calls[1]![1]).toEqual(pi_create.mock.calls[0]![1]);
    }
  );

  test("a stripe idempotency error is ours: 502, reported, and the gift id is free", async () => {
    const { key } = await seed();
    pi_create.mockRejectedValueOnce(
      new Stripe.errors.StripeIdempotencyError({
        message: "other params",
        type: "idempotency_error",
      } as never)
    );

    const res = await post(key.key, body());

    expect(res.status).toBe(502);
    expect(report_error).toHaveBeenCalled();
    expect(await db().select().from(partner_payments)).toHaveLength(0);
  });

  test.each([
    ["a paypal 5xx", () => new PayPalApiError("create order", 500, "{}"), 503],
    [
      "a paypal refusal",
      () => new PayPalApiError("create order", 422, "{}"),
      502,
    ],
  ])(
    "%s is answered as a provider failure, not a plain 500",
    async (_, err, status) => {
      const { key } = await seed();
      create_order.mockRejectedValueOnce(err());

      const res = await post(key.key, body({ method: "paypal" }));

      expect(res.status).toBe(status);
      expect((await res.json()).code).toBe("provider_error");
    }
  );

  test("a chariot 5xx is a retryable 503 and its claim holds", async () => {
    const { key } = await seed();
    create_grant.mockRejectedValueOnce(new ChariotError(502, "{}", null));

    const res = await post(key.key, daf("g-1", "wf_1"));

    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("120");
    expect(await db().select().from(partner_payments)).toHaveLength(1);
  });

  test("a replaced paypal order's payment id still reads, as cancelled, with its own gift id", async () => {
    const { key } = await seed();
    const first = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockResolvedValue({ status: "VOIDED" });
    create_order.mockResolvedValue({ id: "ORDER-2" });
    const again = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();

    const old = await (await get(key.key, first.id)).json();

    expect(old).toMatchObject({
      id: first.id,
      gift_id: "gift-1",
      status: "cancelled",
    });
    expect(again.id).not.toBe(first.id);
    expect((await (await get(key.key, again.id)).json()).gift_id).toBe(
      "gift-1"
    );
  });

  test("a paypal failure after a reissue keeps the old payment readable, and its retry finds the same order", async () => {
    const { key } = await seed();
    const first = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockResolvedValue({ status: "VOIDED" });
    create_order.mockRejectedValueOnce(
      new PayPalApiError("create order", 500, "{}")
    );

    expect((await post(key.key, body({ method: "paypal" }))).status).toBe(503);

    expect((await (await get(key.key, first.id)).json()).status).toBe(
      "cancelled"
    );
    await stale();
    create_order.mockResolvedValue({ id: "ORDER-3" });
    const retry = await post(key.key, body({ method: "paypal" }));
    expect(retry.status).toBe(200);
    expect(create_order.mock.calls.at(-1)![1]).toBe(
      `order-${(await retry.json()).id}`
    );
  });

  test("a paypal timeout keeps the claim, so the retry reuses the donation and its request id", async () => {
    const { key } = await seed();
    create_order.mockRejectedValueOnce(
      Object.assign(new Error("timed out"), { name: "TimeoutError" })
    );
    expect((await post(key.key, body({ method: "paypal" }))).status).toBe(503);
    const [held] = await db().select().from(partner_payments);
    await stale();

    const retry = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();

    expect(retry.id).toBe(held!.donation_id);
    expect(await donation_rows()).toHaveLength(1);
  });

  test("a replaced order the donor paid anyway reads as paid, not cancelled", async () => {
    const { key } = await seed();
    const first = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockResolvedValue({ status: "VOIDED" });
    create_order.mockResolvedValue({ id: "ORDER-2" });
    await post(key.key, body({ method: "paypal" }));
    await db()
      .update(donations)
      .set({ status: "settled" })
      .where(eq(donations.id, first.id));

    expect((await (await get(key.key, first.id)).json()).status).toBe(
      "succeeded"
    );
  });

  test("a takeover by a new gift must be the same request, or it is a conflict", async () => {
    const { key } = await seed();
    create_grant.mockRejectedValueOnce(new Error("lost the reply"));
    await post(key.key, daf("g-1", "wf_1"));
    await stale("g-1");
    const other_amount = daf("g-2", "wf_1");
    other_amount.amount.gift = 6000;

    const res = await post(key.key, other_amount);

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("idempotency_conflict");
    expect((await db().select().from(partner_payments))[0]!.gift_id).toBe(
      "g-1"
    );
  });

  test("a takeover by a new gift takes that gift's page, not the first one's", async () => {
    const { key, mine } = await seed();
    await db().insert(hosted_sites).values({ npo_id: mine.id, label: "hope" });
    create_grant.mockRejectedValueOnce(new Error("lost the reply"));
    const page = (token: string) => `https://hope.better.giving/gift/${token}`;
    await post(key.key, { ...daf("g-1", "wf_1"), gift_url: page("first") });
    await stale("g-1");

    const res = await post(key.key, {
      ...daf("g-2", "wf_1"),
      gift_url: page("second"),
    });

    expect(res.status).toBe(200);
    const { id } = await res.json();
    expect(await partner_gift_url(id)).toBe(page("second"));
  });

  test("a takeover that flips the contribution choice is a conflict, and the row keeps its own", async () => {
    const { key } = await seed();
    create_grant.mockRejectedValueOnce(new Error("lost the reply"));
    await post(key.key, daf("g-1", "wf_1"));
    await stale("g-1");
    // no contribution, so the flipped choice is the only difference
    const flipped = { ...daf("g-2", "wf_1"), contribution_offered: false };
    expect(fingerprint_of(flipped as never)).toBe(
      fingerprint_of({ ...flipped, contribution_offered: true } as never)
    );

    const res = await post(key.key, flipped);

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("idempotency_conflict");
    const [row] = await db().select().from(partner_payments);
    expect(row!.gift_id).toBe("g-1");
    expect(row!.contribution_row).toBe(true);
  });

  test("a chariot rate limit is a retryable 503, and a chariot refusal is a 502 that closes its row", async () => {
    const { key } = await seed();
    create_grant.mockRejectedValueOnce(new ChariotError(429, "{}", null));
    expect((await post(key.key, daf("g-1", "wf_1"))).status).toBe(503);

    create_grant.mockRejectedValueOnce(new ChariotError(422, "{}", null));
    const res = await post(key.key, daf("g-2", "wf_2"));

    expect(res.status).toBe(502);
    expect(report_error).toHaveBeenCalled();
    expect(await db().select().from(partner_payments)).toHaveLength(1);
    expect(
      (await donation_rows()).filter((r) => r.status === "failed")
    ).toHaveLength(1);
  });

  test("a paypal order still CREATED is replayed whatever its age: only paypal's word that it is void replaces it", async () => {
    const { key } = await seed();
    const first = await (
      await post(key.key, body({ method: "paypal" }))
    ).json();
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 5 * 3600_000).toISOString() });
    get_order.mockResolvedValue({ status: "CREATED" });

    expect(
      await (await post(key.key, body({ method: "paypal" }))).json()
    ).toEqual(first);
    expect(create_order).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["a dropped connection", () => new TypeError("fetch failed")],
    [
      "an unreadable reply",
      () => new SyntaxError("Unexpected end of JSON input"),
    ],
  ])(
    "%s on paypal keeps the claim, and the retry finds the same order identity",
    async (_, err) => {
      const { key } = await seed();
      create_order.mockRejectedValueOnce(err());

      const res = await post(key.key, body({ method: "paypal" }));

      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("120");
      const [held] = await db().select().from(partner_payments);
      expect(held).toBeDefined();
      expect((await donation_rows())[0]!.status).toBe("created");
      await stale();

      const retry = await (
        await post(key.key, body({ method: "paypal" }))
      ).json();

      expect(retry.id).toBe(held!.donation_id);
      expect(create_order.mock.calls[1]![1]).toBe(
        create_order.mock.calls[0]![1]
      );
      expect(create_order.mock.calls[0]![1]).toBe(`order-${held!.donation_id}`);
    }
  );

  test("a dropped connection on the daf rail is a retryable 503, not a bare 500, and keeps the claim", async () => {
    const { key } = await seed();
    create_grant.mockRejectedValueOnce(new TypeError("fetch failed"));

    const res = await post(key.key, daf("g-1", "wf_1"));

    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("120");
    const [held] = await db().select().from(partner_payments);
    await stale("g-1");
    const retry = await (await post(key.key, daf("g-1", "wf_1"))).json();
    expect(retry.id).toBe(held!.donation_id);
    // the retry asks for the same authorization, not a new one
    expect(create_grant.mock.calls.map((c) => c[0].workflowSessionId)).toEqual([
      "wf_1",
      "wf_1",
    ]);
  });

  test("a lost answer is reported, so a lasting cause does not loop unseen", async () => {
    const { key } = await seed();
    create_order.mockRejectedValueOnce(new TypeError("fetch failed"));

    await post(key.key, body({ method: "paypal" }));

    // a degradation (a provider outage reads as a rate), not one of our bugs
    expect(report_degraded).toHaveBeenCalledWith(
      expect.any(TypeError),
      expect.objectContaining({ where: "partner", provider: "lost answer" })
    );
    expect(report_error).not.toHaveBeenCalled();
  });

  test("an undici socket error with an errno cause is a lost answer too", async () => {
    const { key } = await seed();
    create_order.mockRejectedValueOnce(
      // a message the text match does not know: only the cause's code makes
      // this a lost answer
      Object.assign(new TypeError("other side closed"), {
        cause: Object.assign(new Error("closed"), { code: "UND_ERR_SOCKET" }),
      })
    );

    const res = await post(key.key, body({ method: "paypal" }));

    expect(res.status).toBe(503);
    expect(await db().select().from(partner_payments)).toHaveLength(1);
  });

  test("undici's bare `terminated` is a lost answer on the text alone", async () => {
    const { key } = await seed();
    create_order.mockRejectedValueOnce(new TypeError("terminated"));

    expect((await post(key.key, body({ method: "paypal" }))).status).toBe(503);
  });

  test.each([
    ["a TypeError of our own", () => new TypeError("x is undefined")],
    [
      "a TypeError that only mentions the network",
      () => new TypeError("network is not a function"),
    ],
    ["a plain Error", () => new Error("boom")],
  ])(
    "%s is not a lost answer: a plain 500, and the gift id is free",
    async (_, err) => {
      const { key } = await seed();
      create_order.mockRejectedValueOnce(err());

      const res = await post(key.key, body({ method: "paypal" }));

      expect(res.status).toBe(500);
      expect(await db().select().from(partner_payments)).toHaveLength(0);
    }
  );

  test.each(["card", "apple_pay", "google_pay"])(
    "a partner %s intent is cards only, with no other method and none of the bank options",
    async (method) => {
      const { key } = await seed();

      await post(key.key, body({ method }));

      const params = pi_create.mock.calls[0]![0];
      expect(params.payment_method_types).toEqual(["card"]);
      expect(params).not.toHaveProperty("automatic_payment_methods");
      expect(params).not.toHaveProperty("payment_method_options");
    }
  );

  test("a partner ach intent stays bank only", async () => {
    const { key } = await seed();

    await post(key.key, body({ method: "ach" }));

    const params = pi_create.mock.calls[0]![0];
    expect(params.payment_method_types).toEqual(["us_bank_account"]);
    expect(params).not.toHaveProperty("payment_method_options");
    expect(params).not.toHaveProperty("automatic_payment_methods");
  });

  test("a daf tribute is saved before the grant exists, and on a recovered request too", async () => {
    const { key } = await seed();
    const tribute = {
      kind: "honor",
      honoree: "Rose Alvarez",
      notify: { name: "Mary Johnson", email: "mary@example.org" },
    };
    let at_grant: { name: string }[] = [];
    create_grant.mockImplementationOnce(async () => {
      at_grant = await db().select().from(donation_tributes);
      throw new TypeError("fetch failed");
    });
    // the first attempt carried the tribute and died with the grant maybe made
    expect(
      (await post(key.key, { ...daf("g-1", "wf_1"), tribute })).status
    ).toBe(503);
    expect(at_grant.map((t) => t.name)).toEqual(["Rose Alvarez"]);

    // a recovery whose first attempt wrote none gets it before its grant too
    await db().delete(donation_tributes);
    await stale("g-1");
    let at_retry: { name: string }[] = [];
    create_grant.mockImplementationOnce(async () => {
      at_retry = await db().select().from(donation_tributes);
      return { id: "grant_1", amount: 5000 };
    });
    expect(
      (await post(key.key, { ...daf("g-1", "wf_1"), tribute })).status
    ).toBe(200);
    expect(at_retry.map((t) => t.name)).toEqual(["Rose Alvarez"]);
    // the notify mapping is the checkout one, from the row the grant settles
    const [row] = await db().select().from(donation_tributes);
    expect(row).toMatchObject({
      name: "Rose Alvarez",
      notif_email: "mary@example.org",
      notif_fullname: "Mary Johnson",
      notif_msg: null,
    });
  });

  test("a daf tribute.notify.message is saved before the grant exists and on a recovered retry", async () => {
    const { key } = await seed();
    const tribute = {
      kind: "honor",
      honoree: "Rose Alvarez",
      notify: {
        name: "Mary Johnson",
        email: "mary@example.org",
        message: "  Thinking of you.  ",
      },
    };
    let at_grant: { notif_msg: string | null }[] = [];
    create_grant.mockImplementationOnce(async () => {
      at_grant = await db().select().from(donation_tributes);
      throw new TypeError("fetch failed");
    });

    expect(
      (await post(key.key, { ...daf("g-daf-msg", "wf_msg"), tribute })).status
    ).toBe(503);
    expect(at_grant.map((t) => t.notif_msg)).toEqual(["Thinking of you."]);

    await db().delete(donation_tributes);
    await stale("g-daf-msg");
    let at_retry: { notif_msg: string | null }[] = [];
    create_grant.mockImplementationOnce(async () => {
      at_retry = await db().select().from(donation_tributes);
      return { id: "grant_msg", amount: 5000 };
    });

    expect(
      (await post(key.key, { ...daf("g-daf-msg", "wf_msg"), tribute })).status
    ).toBe(200);
    expect(at_retry.map((t) => t.notif_msg)).toEqual(["Thinking of you."]);
    const [row] = await db().select().from(donation_tributes);
    expect(row).toMatchObject({
      name: "Rose Alvarez",
      notif_email: "mary@example.org",
      notif_fullname: "Mary Johnson",
      notif_msg: "Thinking of you.",
    });
  });

  test("a mismatched retry of a gift id is a 409 before any current setting is read", async () => {
    const { key } = await seed();
    await post(key.key, body());
    await db()
      .update(npos)
      .set({ donate_methods: ["daf"] })
      .where(eq(npos.registration_number, "EIN-MINE"));

    for (const patch of [
      { currency: "EUR" },
      { method: "ach" },
      { method: "paypal" },
    ]) {
      const res = await post(key.key, body(patch));
      expect([res.status, (await res.json()).code]).toEqual([
        409,
        "idempotency_conflict",
      ]);
    }
    expect(pi_create).toHaveBeenCalledTimes(1);
  });

  test("a daf repeat is answered from the record", async () => {
    const { key } = await seed();
    const first = await (await post(key.key, daf("g-1", "wf_1"))).json();
    create_grant.mockClear();

    expect(await (await post(key.key, daf("g-1", "wf_1"))).json()).toEqual(
      first
    );
    expect(create_grant).not.toHaveBeenCalled();
  });

  test("a daf payment without an authorized session is invalid_request", async () => {
    const { key } = await seed();

    const res = await post(key.key, body({ method: "daf" }));

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_request");
    expect(create_grant).not.toHaveBeenCalled();
  });

  test("a daf authorization that ran out is 410 authorization_expired", async () => {
    const { key } = await seed();
    create_grant.mockRejectedValue(new ChariotError(410, "{}", null));

    const res = await post(
      key.key,
      body({
        method: "daf",
        amount: {
          gift: 5000,
          gift_fee_cover: 0,
          contribution: 0,
          contribution_fee_cover: 0,
        },
        authorized_session_id: "wf_old",
      })
    );

    expect(res.status).toBe(410);
    expect((await res.json()).code).toBe("authorization_expired");
  });

  test("the same gift_id again answers the same payment and makes no second session", async () => {
    const { key } = await seed();

    const first = await (await post(key.key, body())).json();
    const again = await post(key.key, body());

    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
    expect(pi_create).toHaveBeenCalledTimes(1);
    expect(await donation_rows()).toHaveLength(1);
  });

  test("two requests at once for one gift_id make one session", async () => {
    const { key } = await seed();

    const [a, b] = await Promise.all([
      post(key.key, body()),
      post(key.key, body()),
    ]);

    expect(pi_create).toHaveBeenCalledTimes(1);
    expect([a.status, b.status].sort()).toEqual([
      200,
      a.status === 200 && b.status === 200 ? 200 : 503,
    ]);
  });

  test.each([
    [
      "amount",
      {
        amount: {
          gift: 6000,
          gift_fee_cover: 0,
          contribution: 0,
          contribution_fee_cover: 0,
        },
      },
    ],
    ["method", { method: "paypal" }],
  ])(
    "the same gift_id with another %s is 409 idempotency_conflict",
    async (_, patch) => {
      const { key } = await seed();
      await post(key.key, body());

      const res = await post(key.key, body(patch));

      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("idempotency_conflict");
      expect(pi_create).toHaveBeenCalledTimes(1);
    }
  );

  describe("a retry that changes the contribution choice", () => {
    // no contribution, so either choice is a valid request
    const no_contribution = {
      amount: {
        gift: 5000,
        gift_fee_cover: 150,
        contribution: 0,
        contribution_fee_cover: 0,
      },
    };

    test.each([
      { first: true, second: false },
      { first: false, second: true },
    ])(
      "contribution_offered $first then $second is 409 idempotency_conflict",
      async ({ first, second }) => {
        const { key } = await seed();
        const made = await post(
          key.key,
          body({ ...no_contribution, contribution_offered: first })
        );
        expect(made.status).toBe(200);

        const res = await post(
          key.key,
          body({ ...no_contribution, contribution_offered: second })
        );

        expect(res.status).toBe(409);
        expect((await res.json()).code).toBe("idempotency_conflict");
        expect(pi_create).toHaveBeenCalledTimes(1);
        const [row] = await db()
          .select({ row: partner_payments.contribution_row })
          .from(partner_payments);
        expect(row).toEqual({ row: first });
      }
    );

    test.each([true, false])(
      "contribution_offered %s again answers the saved payment",
      async (offered) => {
        const { key } = await seed();
        const sent = body({
          ...no_contribution,
          contribution_offered: offered,
        });
        const first = await (await post(key.key, sent)).json();

        const again = await post(key.key, sent);

        expect(again.status).toBe(200);
        expect(await again.json()).toEqual(first);
        expect(pi_create).toHaveBeenCalledTimes(1);
      }
    );

    test("a payment saved before the column is judged by its recorded choice, not its fingerprint", async () => {
      const { key } = await seed();
      const sent = body({ ...no_contribution, contribution_offered: true });
      // an older row's stored fingerprint holds no flag; it must stay so, or
      // hashing the flag in would conflict every legitimate retry of one
      expect(fingerprint_of(sent as never)).toBe(
        fingerprint_of({ ...sent, contribution_offered: false } as never)
      );
      const first = await (await post(key.key, sent)).json();
      // a row from before this deploy: no column, and the attribution holds it
      await db().update(partner_payments).set({ contribution_row: null });

      const same = await post(key.key, sent);
      const flipped = await post(
        key.key,
        body({ ...no_contribution, contribution_offered: false })
      );

      expect(same.status).toBe(200);
      expect(await same.json()).toEqual(first);
      expect(flipped.status).toBe(409);
      expect(pi_create).toHaveBeenCalledTimes(1);
    });
  });

  test("a repeat of a stored payment answers its usd parts, and makes no second one", async () => {
    const { key, mine } = await seed();
    const id = crypto.randomUUID();
    await db().insert(donations).values({
      id,
      upusd: 1,
      status: "created",
      amount_base: 50,
      amount_tip: 7.5,
      amount_fee_allowance: 1.8,
      currency: "USD",
      frequency: "one-time",
      source: "partner-api",
      via: "stripe",
    });
    const client = { provider: "stripe" as const, token: "pi_old_secret" };
    await db()
      .insert(partner_payments)
      .values({
        npo_id: mine.id,
        gift_id: "gift-1",
        // written out: stored rows hold this hash of `body()`, and a repeat
        // whose hash differs from its row's is refused
        fingerprint:
          "6413fc6694c3120a5cd6fc15b5ec1ee4cf3a265a735fde22bb9dfec73aa266d5",
        method: "card",
        currency: "USD",
        amount: body().amount,
        attribution: {
          form: { id: "form-1", name: "Give" },
          contribution_offered: true,
          deployment_origin: "https://giving.example.org",
        },
        claim_id: "done",
        donation_id: id,
        response: { id, client },
      });

    const res = await post(key.key, body());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id,
      amount_usd: body().amount,
      usd_per_unit: "1",
      client,
    });
    expect(pi_create).not.toHaveBeenCalled();
  });

  test("a gift_id is unique per tenant, not across them", async () => {
    const { key, other } = await seed();

    expect((await post(key.key, body())).status).toBe(200);
    expect((await post(other.key, body())).status).toBe(200);

    expect(pi_create).toHaveBeenCalledTimes(2);
  });

  test("the payment is for the key's own nonprofit, whatever the body names", async () => {
    const { key, mine, theirs } = await seed();

    const res = await post(
      key.key,
      body({ to_id: theirs.id, npo_id: theirs.id })
    );

    expect(res.status).toBe(200);
    const [row] = await db()
      .select({ npo_id: donation_recipients.npo_id })
      .from(donation_recipients);
    expect(row!.npo_id).toBe(mine.id);
    const rows = await db()
      .select({ npo_id: partner_payments.npo_id })
      .from(partner_payments);
    expect(rows).toEqual([{ npo_id: mine.id }]);
  });

  test("a gift below the minimum is 422 below_minimum with minimum_minor, and the gift_id stays free", async () => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({
        amount: {
          gift: 100,
          gift_fee_cover: 0,
          contribution: 0,
          contribution_fee_cover: 0,
        },
      })
    );

    expect(res.status).toBe(422);
    const problem = await res.json();
    expect(problem.code).toBe("below_minimum");
    expect(problem.minimum_minor).toBe(200);
    expect(pi_create).not.toHaveBeenCalled();

    expect((await post(key.key, body())).status).toBe(200);
  });

  test("a total over the method's largest is 422 above_maximum, and the gift_id stays free", async () => {
    const { key } = await seed();
    const ach = (gift: number) =>
      body({
        method: "ach",
        amount: {
          gift,
          gift_fee_cover: 0,
          contribution: 1,
          contribution_fee_cover: 0,
        },
      });

    const res = await post(key.key, ach(99_999_999));

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: "above_maximum",
      detail: "ach takes at most 999999.99 USD.",
    });
    expect(pi_create).not.toHaveBeenCalled();
    expect((await post(key.key, ach(99_999_998))).status).toBe(200);
  });

  test("a rail the nonprofit did not enable is 422 unsupported", async () => {
    const { key } = await seed();
    await db()
      .update(npos)
      .set({ donate_methods: ["stripe"] })
      .where(eq(npos.registration_number, "EIN-MINE"));

    const res = await post(key.key, body({ method: "ach" }));

    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("unsupported");
  });

  test("crypto for a nonprofit that doesn't take it is unsupported", async () => {
    const { key } = await seed();

    const res = await post(key.key, body({ method: "crypto", coin: "BTC" }));

    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("unsupported");
  });

  test("a contribution the form never offered is invalid_request", async () => {
    const { key } = await seed();

    const res = await post(key.key, body({ contribution_offered: false }));

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_request");
  });

  test("the payment records whether the form showed the contribution row", async () => {
    const { key } = await seed();

    const on = await post(key.key, body({ gift_id: "gift-row-on" }));
    const off = await post(
      key.key,
      body({
        gift_id: "gift-row-off",
        contribution_offered: false,
        amount: {
          gift: 5000,
          gift_fee_cover: 0,
          contribution: 0,
          contribution_fee_cover: 0,
        },
      })
    );

    expect([on.status, off.status]).toEqual([200, 200]);
    const rows = await db()
      .select({
        gift_id: partner_payments.gift_id,
        row: partner_payments.contribution_row,
      })
      .from(partner_payments)
      .where(
        inArray(partner_payments.gift_id, ["gift-row-on", "gift-row-off"])
      );
    expect(Object.fromEntries(rows.map((r) => [r.gift_id, r.row]))).toEqual({
      "gift-row-on": true,
      "gift-row-off": false,
    });
  });

  test("a negative part is invalid_request naming the field", async () => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({
        amount: {
          gift: 5000,
          gift_fee_cover: -1,
          contribution: 0,
          contribution_fee_cover: 0,
        },
      })
    );

    expect(res.status).toBe(400);
    const problem = await res.json();
    expect(problem.errors[0].path).toBe("amount.gift_fee_cover");
  });

  test("a missing or unknown key is 401 key_invalid", async () => {
    await seed();

    expect((await post(null, body())).status).toBe(401);
    expect((await post("spk_nope", body())).status).toBe(401);
  });

  test("a repeat of a made payment spends none of the donor address's limit, and another nonprofit has its own", async () => {
    const { key, other } = await seed();
    // mid-minute, so the limiter's 60s window can't roll over mid-test
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-25T10:00:20.000Z"));
    onTestFinished(() => void vi.useRealTimers());
    await post(key.key, body({ donor_ip: "203.0.113.5" }));
    for (let i = 0; i < DONOR_IP_QUOTA.max * 2; i++) {
      expect(
        (await post(key.key, body({ donor_ip: "203.0.113.5" }))).status
      ).toBe(200);
    }
    for (let i = 1; i < DONOR_IP_QUOTA.max; i++) {
      await post(key.key, body({ gift_id: `n-${i}`, donor_ip: "203.0.113.5" }));
    }
    expect(
      (
        await post(
          key.key,
          body({ gift_id: "n-over", donor_ip: "203.0.113.5" })
        )
      ).status
    ).toBe(429);
    expect(
      (await post(other.key, body({ gift_id: "o-1", donor_ip: "203.0.113.5" })))
        .status
    ).toBe(200);
  });

  test("one donor address is limited, answered 429 with retry-after", async () => {
    const { key } = await seed();
    // mid-minute, so the limiter's 60s window can't roll over mid-test
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-25T10:00:20.000Z"));
    onTestFinished(() => void vi.useRealTimers());

    for (let i = 0; i < DONOR_IP_QUOTA.max; i++) {
      const res = await post(
        key.key,
        body({ gift_id: `g-${i}`, donor_ip: "203.0.113.9" })
      );
      expect(res.status).toBe(200);
    }
    const limited = await post(
      key.key,
      body({ gift_id: "g-over", donor_ip: "203.0.113.9" })
    );

    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
    const elsewhere = await post(
      key.key,
      body({ gift_id: "g-else", donor_ip: "203.0.113.10" })
    );
    expect(elsewhere.status).toBe(200);
  });
});

describe("GET /api/partner/v1/payments/{id}", () => {
  test("answers the payment as held, and never calls a processor", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    pi_create.mockClear();

    const res = await get(key.key, id);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      id,
      gift_id: "gift-1",
      status: "pending",
      method: "card",
      amount: {
        gift: 5000,
        gift_fee_cover: 150,
        contribution: 750,
        contribution_fee_cover: 30,
      },
      currency: "USD",
      amount_usd: body().amount,
      usd_per_unit: "1",
      fee: null,
      net_usd: null,
      fees_usd: null,
      occurred_at: expect.any(String),
      allocation: null,
      stripe_payout: null,
    });
    expect(pi_create).not.toHaveBeenCalled();
  });

  test("a settled donation reads succeeded", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    await db()
      .update(donations)
      .set({ status: "settled" })
      .where(eq(donations.id, id));

    expect((await (await get(key.key, id)).json()).status).toBe("succeeded");
  });

  test("another nonprofit's key reads 404 for it", async () => {
    const { key, other } = await seed();
    const { id } = await (await post(key.key, body())).json();

    const res = await get(other.key, id);

    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("not_found");
  });
});

describe("POST /api/partner/v1/payments - Idempotency-Key", () => {
  const post_keyed = (token: string, payload: unknown, idem: string) =>
    action({
      request: new Request("https://app.test/api/partner/v1/payments", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          "idempotency-key": idem,
        },
        body: JSON.stringify(payload),
      }),
      params: {},
      context: {},
    } as never);

  test("the same key on another gift_id is a conflict and makes no second payment", async () => {
    const { key } = await seed();
    await post_keyed(key.key, body(), "idem-1");

    const res = await post_keyed(
      key.key,
      body({ gift_id: "gift-2" }),
      "idem-1"
    );

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("idempotency_conflict");
    expect(pi_create).toHaveBeenCalledTimes(1);
  });

  test("the same key and body replays the first answer and makes no second payment", async () => {
    const { key } = await seed();
    const first = await (await post_keyed(key.key, body(), "idem-1")).json();

    const res = await post_keyed(key.key, body(), "idem-1");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(first);
    expect(pi_create).toHaveBeenCalledTimes(1);
    expect(await donation_rows()).toHaveLength(1);
  });

  test("the same key with another body is a conflict", async () => {
    const { key } = await seed();
    await post_keyed(key.key, body(), "idem-1");

    const res = await post_keyed(
      key.key,
      body({ donor: { email: "other@example.org", first_name: "O" } }),
      "idem-1"
    );

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("idempotency_conflict");
    expect(pi_create).toHaveBeenCalledTimes(1);
  });

  test("a bank payment that failed is answered again, not replaced, with or without its key", async () => {
    const { key } = await seed();
    const ach = body({ method: "ach" });
    const first = await (await post_keyed(key.key, ach, "idem-1")).json();
    await db()
      .update(donations)
      .set({ status: "failed" })
      .where(eq(donations.id, first.id));

    expect(await (await post(key.key, ach)).json()).toEqual(first);
    expect(await (await post_keyed(key.key, ach, "idem-1")).json()).toEqual(
      first
    );
    expect(pi_create).toHaveBeenCalledOnce();
    expect((await (await get(key.key, first.id)).json()).status).toBe("failed");
  });

  test("a key stays its gift's through a voided paypal order's replace, even when the new order is refused", async () => {
    const { key } = await seed();
    const paypal = body({ method: "paypal" });
    await post_keyed(key.key, paypal, "idem-1");
    await db()
      .update(partner_payments)
      .set({ created_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    get_order.mockResolvedValue({ status: "VOIDED" });
    create_order.mockRejectedValueOnce(
      new PayPalApiError("create order", 422, "{}")
    );
    expect((await post_keyed(key.key, paypal, "idem-1")).status).toBe(502);

    const other = await post_keyed(
      key.key,
      body({ method: "paypal", gift_id: "gift-2" }),
      "idem-1"
    );
    expect(other.status).toBe(409);
    expect((await other.json()).code).toBe("idempotency_conflict");

    // the replaced row holds the key under a renamed gift id, so only the
    // key's own check sees a flipped choice on the same gift_id
    const flipped = await post_keyed(
      key.key,
      body({ method: "paypal", contribution_offered: false }),
      "idem-1"
    );
    expect(flipped.status).toBe(409);
    expect((await flipped.json()).code).toBe("idempotency_conflict");

    create_order.mockResolvedValue({ id: "ORDER-2" });
    const again = await post_keyed(key.key, paypal, "idem-1");
    expect(again.status).toBe(200);
    expect((await again.json()).client.token).toBe("ORDER-2");
  });

  test("another nonprofit's same key is its own", async () => {
    const { key, other } = await seed();
    await post_keyed(key.key, body(), "idem-1");

    const res = await post_keyed(other.key, body(), "idem-1");

    expect(res.status).toBe(200);
    expect(pi_create).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["empty", ""],
    ["over 255 characters", "k".repeat(256)],
  ])("a key that is %s is refused before any payment", async (_, idem) => {
    const { key } = await seed();

    const res = await post_keyed(key.key, body(), idem);

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_request");
    expect(pi_create).not.toHaveBeenCalled();
  });

  test("a gift made with no key is still answered by its gift_id", async () => {
    const { key } = await seed();
    const first = await (await post(key.key, body())).json();

    const res = await post(key.key, body());

    expect(await res.json()).toEqual(first);
    expect(pi_create).toHaveBeenCalledTimes(1);
  });
});

describe("what a partner gift carries onto its donation", () => {
  const seed_program = (npo_id: number, id = crypto.randomUUID()) =>
    db()
      .insert(programs)
      .values({
        id,
        npo_id,
        title: "Clean water",
        description_pt: "[]",
      })
      .returning()
      .then(([p]) => p!);

  const seed_campaign = async (
    npo_id: number,
    patch: Partial<typeof campaigns.$inferInsert> = {}
  ) => {
    const staff = (await db().select().from(user))[0]!;
    const [c] = await db()
      .insert(campaigns)
      .values({
        id: crypto.randomUUID(),
        owner_npo_id: npo_id,
        creator_id: staff.id,
        name: "Winter drive",
        slug: `winter-${crypto.randomUUID().slice(0, 8)}`,
        status: "live",
        ...patch,
      })
      .returning();
    return c!;
  };

  test("the program, the campaign and the tribute reach the donation settlement reads", async () => {
    const { key, mine } = await seed();
    const program = await seed_program(mine.id);
    const campaign = await seed_campaign(mine.id, {
      program_id: program.id,
      program_name: program.title,
    });

    const { id } = await (
      await post(
        key.key,
        body({
          campaign: { id: campaign.id, name: "Winter drive" },
          tribute: { kind: "honor", honoree: "Rose Alvarez" },
        })
      )
    ).json();

    const don = (await donation_get(id))!;
    expect(don.campaign_id).toBe(campaign.id);
    // the campaign's own program is the one credited
    expect(don.program).toEqual({ id: program.id, name: "Clean water" });
    expect(don.tribute?.full_name).toBe("Rose Alvarez");
  });

  test("a program with no campaign is carried as it is", async () => {
    const { key, mine } = await seed();
    const program = await seed_program(mine.id);

    const { id } = await (
      await post(
        key.key,
        body({ program: { id: program.id, name: "ignored by the server" } })
      )
    ).json();

    const don = (await donation_get(id))!;
    expect(don.program).toEqual({ id: program.id, name: "Clean water" });
    expect(don.campaign_id).toBeUndefined();
  });

  test("a campaign or program of another nonprofit is dropped, and the gift still goes through", async () => {
    const { key, theirs } = await seed();
    const program = await seed_program(theirs.id);
    const campaign = await seed_campaign(theirs.id);

    const res = await post(
      key.key,
      body({
        campaign: { id: campaign.id, name: "x" },
        program: { id: program.id, name: "x" },
      })
    );

    expect(res.status).toBe(200);
    const don = (await donation_get((await res.json()).id))!;
    expect(don.campaign_id).toBeUndefined();
    expect(don.program).toBeUndefined();
  });

  test("a held claim is recovered after its campaign closes, while a new gift to it is still refused", async () => {
    const { key, mine } = await seed();
    const campaign = await seed_campaign(mine.id);
    const daf_gift = (gift_id: string, session: string) =>
      body({
        gift_id,
        method: "daf",
        amount: {
          gift: 5000,
          gift_fee_cover: 0,
          contribution: 0,
          contribution_fee_cover: 0,
        },
        authorized_session_id: session,
        campaign: { id: campaign.id, name: "Winter drive" },
      });
    // the grant is made but its reply is lost: the claim is kept
    create_grant.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await post(key.key, daf_gift("g-1", "wf_1"))).status).toBe(503);
    await db()
      .update(campaigns)
      .set({ status: "draft" })
      .where(eq(campaigns.id, campaign.id));
    await db()
      .update(partner_payments)
      .set({ claimed_at: new Date(Date.now() - 3 * 60_000).toISOString() });

    const recovered = await post(key.key, daf_gift("g-1", "wf_1"));

    expect(recovered.status).toBe(200);
    const don = (await donation_get((await recovered.json()).id))!;
    expect(don.campaign_id).toBe(campaign.id);
    const fresh = await post(key.key, daf_gift("g-2", "wf_2"));
    expect(fresh.status).toBe(422);
    expect((await fresh.json()).code).toBe("unsupported");
  });

  test("a retry of a held claim that names another, closed campaign is refused", async () => {
    const { key, mine } = await seed();
    const open = await seed_campaign(mine.id);
    const closed = await seed_campaign(mine.id, { status: "draft" });
    const gift = (campaign_id: string) =>
      body({
        gift_id: "g-1",
        method: "daf",
        amount: {
          gift: 5000,
          gift_fee_cover: 0,
          contribution: 0,
          contribution_fee_cover: 0,
        },
        authorized_session_id: "wf_1",
        campaign: { id: campaign_id, name: "Drive" },
      });
    create_grant.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await post(key.key, gift(open.id))).status).toBe(503);
    await db()
      .update(partner_payments)
      .set({ claimed_at: new Date(Date.now() - 3 * 60_000).toISOString() });

    const res = await post(key.key, gift(closed.id));

    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("unsupported");
  });

  test("a campaign that is not taking gifts is refused, and the gift_id stays free", async () => {
    const { key, mine } = await seed();
    const campaign = await seed_campaign(mine.id, { status: "draft" });
    const named = { campaign: { id: campaign.id, name: "Winter drive" } };

    const res = await post(key.key, body(named));

    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("unsupported");
    expect(await donation_rows()).toHaveLength(0);
    expect((await post(key.key, body())).status).toBe(200);
  });
});

describe("a refunded gift", () => {
  const arrival = {
    coin: "USDC",
    coin_amount: "59.3",
    valued_by: "arrival_rate" as const,
    repeat_of: null,
    amount: {
      gift: 5000,
      gift_fee_cover: 150,
      contribution: 750,
      contribution_fee_cover: 30,
    },
  };

  test.each(["refunded", "refunded_loss"])(
    "that settled first reads refunded when it is %s",
    async (status) => {
      const { key } = await seed();
      const { id } = await (await post(key.key, body())).json();
      await db()
        .update(partner_payments)
        .set({ arrival })
        .where(eq(partner_payments.donation_id, id));
      await db().update(donations).set({ status }).where(eq(donations.id, id));

      expect((await (await get(key.key, id)).json()).status).toBe("refunded");
    }
  );

  test("that never settled reads failed, not refunded", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    await db()
      .update(donations)
      .set({ status: "refunded" })
      .where(eq(donations.id, id));

    expect((await (await get(key.key, id)).json()).status).toBe("failed");
  });
});

describe("a donor limited without an address", () => {
  const first_over = async (patch: (i: number) => Record<string, unknown>) => {
    const { key } = await seed();
    // mid-minute, so the limiter's 60s window can't roll over mid-test
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-25T10:00:20.000Z"));
    onTestFinished(() => void vi.useRealTimers());
    for (let i = 0; i < DONOR_IP_QUOTA.max; i++) {
      expect(
        (await post(key.key, body({ gift_id: `g-${i}`, ...patch(i) }))).status
      ).toBe(200);
    }
    return post(key.key, body({ gift_id: "g-over", ...patch(-1) }));
  };

  test("with no donor_ip is limited per donor email, case aside", async () => {
    const limited = await first_over((i) => ({
      donor: { email: i % 2 ? "DONOR@example.org" : "donor@example.org" },
    }));

    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
  });

  test("another donor email has a limit of its own", async () => {
    const { key } = await seed();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-25T10:00:20.000Z"));
    onTestFinished(() => void vi.useRealTimers());
    for (let i = 0; i < DONOR_IP_QUOTA.max; i++) {
      await post(key.key, body({ gift_id: `g-${i}` }));
    }

    const res = await post(
      key.key,
      body({ gift_id: "g-else", donor: { email: "else@example.org" } })
    );

    expect(res.status).toBe(200);
  });

  test("one that sends a donor_ip is still limited by it, whatever its email", async () => {
    const limited = await first_over((i) => ({
      donor_ip: "203.0.113.40",
      donor: { email: `donor-${i}@example.org` },
    }));

    expect(limited.status).toBe(429);
  });
});

describe("a stripe amount refusal", () => {
  test("that the amount is too small is stripe's refusal, with no platform minimum stated", async () => {
    const { key } = await seed();
    pi_create.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        type: "invalid_request_error",
        code: "amount_too_small",
        message: "Amount must convert to at least 50 cents.",
      })
    );

    const res = await post(key.key, body());

    expect(res.status).toBe(422);
    const problem = await res.json();
    expect(problem.code).toBe("below_minimum");
    expect(problem.detail).toBe(
      "This amount is below the minimum for this payment method. Try a larger amount or a different payment method."
    );
    // the $2 platform minimum is not what applied
    expect(problem).not.toHaveProperty("minimum_minor");
    // the refusal closes its claim, so the gift id is free again
    pi_create.mockResolvedValue({ client_secret: "pi_1_secret_x" });
    expect((await post(key.key, body())).status).toBe(200);
  });

  test("that the amount is below the platform minimum still states it", async () => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({
        amount: {
          gift: 100,
          gift_fee_cover: 0,
          contribution: 0,
          contribution_fee_cover: 0,
        },
      })
    );

    expect((await res.json()).minimum_minor).toBe(200);
  });
});

describe("the gift's page on the nonprofit's own site", () => {
  const GIFT_URL = "https://hope.better.giving/gift/7Qk3-mVx9Lr2NpA4";
  const seed_site = (npo_id: number, label: string) =>
    db().insert(hosted_sites).values({ npo_id, label });

  test("is kept for the receipt, and no answer repeats it", async () => {
    const { key, mine } = await seed();
    await seed_site(mine.id, "hope");

    const res = await post(key.key, body({ gift_url: GIFT_URL }));

    expect(res.status).toBe(200);
    const made = await res.text();
    const { id } = JSON.parse(made);
    expect(await partner_gift_url(id)).toBe(GIFT_URL);
    expect(made).not.toContain("7Qk3");
    expect(await (await get(key.key, id)).text()).not.toContain("7Qk3");
  });

  test.each([
    ["another nonprofit's site", "https://faith.better.giving/gift/tok_1"],
    ["any other host", "https://hope.better.giving.evil.example/gift/tok_1"],
    ["plain http", "http://hope.better.giving/gift/tok_1"],
    ["another path", "https://hope.better.giving/login/tok_1"],
    ["a query", "https://hope.better.giving/gift/tok_1?next=x"],
  ])("%s is refused, and the gift_id stays free", async (_, gift_url) => {
    const { key, mine, theirs } = await seed();
    // theirs first: a lookup that forgets the nonprofit would read this one
    await seed_site(theirs.id, "faith");
    await seed_site(mine.id, "hope");

    const res = await post(key.key, body({ gift_url }));

    expect(res.status).toBe(400);
    expect((await res.json()).errors).toEqual([
      { path: "gift_url", message: expect.any(String) },
    ]);
    expect(pi_create).not.toHaveBeenCalled();
    expect((await post(key.key, body({ gift_url: GIFT_URL }))).status).toBe(
      200
    );
  });

  test("is refused for a nonprofit with no hosted site", async () => {
    const { key } = await seed();

    const res = await post(key.key, body({ gift_url: GIFT_URL }));

    expect(res.status).toBe(400);
    expect(await donation_rows()).toHaveLength(0);
  });
});

describe("a gift in another currency", () => {
  const RATES: Record<string, number> = {
    USD: 1,
    EUR: 0.93423,
    JPY: 161.87489999,
    INR: 85.1,
    KWD: 0.30785,
  };
  const amount = {
    gift: 5000,
    gift_fee_cover: 150,
    contribution: 750,
    contribution_fee_cover: 22,
  };

  beforeEach(async () => {
    await save_stripe_currencies(db() as never, ["usd", "eur", "jpy", "inr"]);
    await db()
      .insert(currency_rates)
      .values({ base_currency: "USD", rates: RATES });
    upusd.mockImplementation(async (c: string) => RATES[c]!);
    return async () => {
      upusd.mockImplementation(async () => 1);
      await db().delete(config);
      await db().delete(currency_rates);
    };
  });

  test.each([
    [
      "EUR",
      5922,
      { base: 50, tip: 7.5, fee_allowance: 1.72 },
      "1.07040022264325",
      [5351, 161, 803, 24],
    ],
    [
      "JPY",
      5922,
      { base: 5000, tip: 750, fee_allowance: 172 },
      "0.00617760999427197",
      [3088, 93, 463, 14],
    ],
  ] as const)(
    "%s is charged as sent, and answered in usd at the rate stored with it",
    async (currency, charged, major, usd_per_unit, usd) => {
      const { key } = await seed();
      const sent = body({ currency, amount });

      const res = await post(key.key, sent);

      expect(res.status).toBe(200);
      const answer = await res.json();
      expect(pi_create.mock.calls[0]![0]).toMatchObject({
        amount: charged,
        currency: expect.stringMatching(new RegExp(currency, "i")),
      });
      const [row] = await donation_rows();
      expect(row).toMatchObject({
        currency,
        amount_base: major.base,
        amount_tip: major.tip,
        amount_fee_allowance: major.fee_allowance,
        upusd: RATES[currency],
      });
      const amount_usd = {
        gift: usd[0],
        gift_fee_cover: usd[1],
        contribution: usd[2],
        contribution_fee_cover: usd[3],
      };
      expect(answer).toMatchObject({ amount_usd, usd_per_unit });

      // a repeat after the rates moved answers the gift's own
      upusd.mockResolvedValue(RATES[currency]! * 1.1);
      await db()
        .update(currency_rates)
        .set({ rates: { USD: 1, [currency]: RATES[currency]! * 1.1 } });
      expect(await (await post(key.key, sent)).json()).toEqual(answer);
      expect(await (await get(key.key, answer.id)).json()).toMatchObject({
        amount,
        currency,
        amount_usd,
        usd_per_unit,
      });
    }
  );

  test("paypal is asked for whole yen, past what a monthly gift can be", async () => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({
        currency: "JPY",
        amount: { ...amount, gift: 100_000 },
        method: "paypal",
      })
    );

    expect(res.status).toBe(200);
    expect(
      create_order.mock.calls[0]![0].purchase_units[0].amount
    ).toMatchObject({ currency_code: "JPY", value: "100922" });
  });

  test("below the minimum names it in the gift's currency, as readiness does", async () => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({ currency: "JPY", amount: { ...amount, gift: 200 } })
    );

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: "below_minimum",
      minimum_minor: 324,
    });
  });

  test.each([
    ["ach", "EUR"],
    ["venmo", "EUR"],
    ["daf", "EUR"],
    ["paypal", "INR"],
    ["card", "KWD"],
  ])("%s in %s is 422 unsupported, and nothing is made", async (method, c) => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({
        method,
        currency: c,
        amount,
        ...(method === "daf" && { authorized_session_id: "wf_1" }),
      })
    );

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: "unsupported",
      detail: expect.stringContaining(c),
    });
    expect(await donation_rows()).toHaveLength(0);
    expect(create_grant).not.toHaveBeenCalled();
  });
});

describe("donor.address", () => {
  test("saves a trimmed donor address on the donation row and maps postal_code to zip_code", async () => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({
        donor: {
          email: "Donor@Example.org",
          first_name: "Ada",
          last_name: "Lovelace",
          address: {
            street: "  123 Main St, Apt 4  ",
            city: " Austin ",
            state: " TX ",
            postal_code: " 78701 ",
            country: " United States ",
          },
        },
      })
    );

    expect(res.status).toBe(200);
    const { id } = await res.json();
    const don = await donation_get(id);
    expect(don).toMatchObject({
      from_addr_street: "123 Main St, Apt 4",
      from_addr_city: "Austin",
      from_addr_state: "TX",
      from_addr_zip_code: "78701",
      from_addr_country: "United States",
    });
  });

  test("saves a street-only or city-only address and omits blank optional subfields", async () => {
    const { key } = await seed();

    const street_only = await post(
      key.key,
      body({
        gift_id: "gift-street-only",
        donor: {
          email: "Donor@Example.org",
          address: {
            street: "  123 Main St  ",
            city: "   ",
            state: "  ",
            postal_code: "",
            country: " ",
          },
        },
      })
    );
    expect(street_only.status).toBe(200);
    const street_don = await donation_get((await street_only.json()).id);
    expect(street_don).toMatchObject({ from_addr_street: "123 Main St" });
    expect(street_don?.from_addr_city).toBeUndefined();
    expect(street_don?.from_addr_state).toBeUndefined();
    expect(street_don?.from_addr_zip_code).toBeUndefined();
    expect(street_don?.from_addr_country).toBeUndefined();

    const city_only = await post(
      key.key,
      body({
        gift_id: "gift-city-only",
        donor: {
          email: "Donor@Example.org",
          address: { city: " Austin " },
        },
      })
    );
    expect(city_only.status).toBe(200);
    const city_don = await donation_get((await city_only.json()).id);
    expect(city_don).toMatchObject({ from_addr_city: "Austin" });
    expect(city_don?.from_addr_street).toBeUndefined();
    expect(city_don?.from_addr_state).toBeUndefined();
    expect(city_don?.from_addr_zip_code).toBeUndefined();
    expect(city_don?.from_addr_country).toBeUndefined();
  });

  test.each([
    [
      "all blank strings",
      { street: "   ", city: "  ", state: " ", postal_code: "", country: " " },
    ],
    [
      "country without street or city",
      { street: "", city: "", country: "United States" },
    ],
    ["empty object", {}],
  ])("omits %s so no empty address is stored", async (_label, address) => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({
        donor: { email: "Donor@Example.org", first_name: "Ada", address },
      })
    );

    expect(res.status).toBe(200);
    const { id } = await res.json();
    const don = await donation_get(id);
    expect(don?.from_addr_street).toBeUndefined();
    expect(don?.from_addr_city).toBeUndefined();
    expect(don?.from_addr_state).toBeUndefined();
    expect(don?.from_addr_zip_code).toBeUndefined();
    expect(don?.from_addr_country).toBeUndefined();
  });

  test.each([
    ["street", "a".repeat(201)],
    ["city", "a".repeat(101)],
    ["state", "a".repeat(101)],
    ["postal_code", "1".repeat(33)],
    ["country", "a".repeat(101)],
  ])(
    "rejects an over-length donor.address.%s as invalid_request",
    async (field, value) => {
      const { key } = await seed();

      const res = await post(
        key.key,
        body({
          donor: {
            email: "Donor@Example.org",
            address: { [field]: value },
          },
        })
      );

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        code: "invalid_request",
        errors: [expect.objectContaining({ path: `donor.address.${field}` })],
      });
      expect(await donation_rows()).toHaveLength(0);
    }
  );

  test("replays the same gift_id when donor.address differs and keeps the stored address", async () => {
    const { key } = await seed();
    const first_body = body({
      donor: {
        email: "Donor@Example.org",
        address: { street: "123 Main St", city: "Austin" },
      },
    });
    const second_body = body({
      donor: {
        email: "Donor@Example.org",
        address: { street: "456 Oak Ave", city: "Denver" },
      },
    });

    const first = await post(key.key, first_body);
    const second = await post(key.key, second_body);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const first_json = await first.json();
    expect(await second.json()).toEqual(first_json);
    expect(await donation_get(first_json.id)).toMatchObject({
      from_addr_street: "123 Main St",
      from_addr_city: "Austin",
    });
  });
});

describe("tribute.notify.message", () => {
  test("saves a trimmed message with line breaks and accepts a 250-character message after trimming", async () => {
    const { key } = await seed();
    const boundary = "a".repeat(250);

    const first = await post(
      key.key,
      body({
        gift_id: "g-multiline",
        tribute: {
          kind: "memory",
          honoree: "Rose Alvarez",
          notify: {
            name: "Mary Johnson",
            email: "mary@example.org",
            message: "  She loved this creek.\nhttps://example.org/creek  ",
          },
        },
      })
    );
    const second = await post(
      key.key,
      body({
        gift_id: "g-max",
        tribute: {
          kind: "honor",
          honoree: "Rose Alvarez",
          notify: {
            name: "Mary Johnson",
            email: "mary@example.org",
            message: `  ${boundary}  `,
          },
        },
      })
    );

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const first_id = (await first.json()).id;
    const second_id = (await second.json()).id;
    const [first_row] = await db()
      .select()
      .from(donation_tributes)
      .where(eq(donation_tributes.donation_id, first_id));
    const [second_row] = await db()
      .select()
      .from(donation_tributes)
      .where(eq(donation_tributes.donation_id, second_id));
    expect(first_row).toMatchObject({
      name: "Rose Alvarez",
      notif_email: "mary@example.org",
      notif_fullname: "Mary Johnson",
      notif_msg: "She loved this creek.\nhttps://example.org/creek",
    });
    expect(second_row?.notif_msg).toBe(boundary);
    expect((await donation_get(first_id))?.tribute?.notif?.from_msg).toBe(
      "She loved this creek.\nhttps://example.org/creek"
    );
  });

  test.each([
    ["omitted", undefined],
    ["empty string", ""],
    ["whitespace-only", "   \n\t  "],
  ])(
    "stores null notif_msg when tribute.notify.message is %s",
    async (_label, message) => {
      const { key } = await seed();
      const notify =
        message === undefined
          ? { name: "Mary Johnson", email: "mary@example.org" }
          : { name: "Mary Johnson", email: "mary@example.org", message };

      const res = await post(
        key.key,
        body({
          tribute: { kind: "honor", honoree: "Rose Alvarez", notify },
        })
      );

      expect(res.status).toBe(200);
      const { id } = await res.json();
      const [row] = await db()
        .select()
        .from(donation_tributes)
        .where(eq(donation_tributes.donation_id, id));
      expect(row?.notif_msg).toBeNull();
      expect((await donation_get(id))?.tribute?.notif?.from_msg).toBe("");
    }
  );

  test("rejects tribute.notify.message over 250 characters as invalid_request", async () => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({
        tribute: {
          kind: "honor",
          honoree: "Rose Alvarez",
          notify: {
            name: "Mary Johnson",
            email: "mary@example.org",
            message: "a".repeat(251),
          },
        },
      })
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "invalid_request",
      errors: [expect.objectContaining({ path: "tribute.notify.message" })],
    });
    expect(await donation_rows()).toHaveLength(0);
    expect(await db().select().from(donation_tributes)).toHaveLength(0);
  });

  test("replays the same gift_id when tribute.notify.message differs and keeps the stored message", async () => {
    const { key } = await seed();
    const first_body = body({
      tribute: {
        kind: "honor",
        honoree: "Rose Alvarez",
        notify: {
          name: "Mary Johnson",
          email: "mary@example.org",
          message: "First note",
        },
      },
    });
    const second_body = body({
      tribute: {
        kind: "honor",
        honoree: "Rose Alvarez",
        notify: {
          name: "Mary Johnson",
          email: "mary@example.org",
          message: "Second note",
        },
      },
    });

    const first = await post(key.key, first_body);
    const second = await post(key.key, second_body);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const first_json = await first.json();
    expect(await second.json()).toEqual(first_json);
    const [row] = await db()
      .select()
      .from(donation_tributes)
      .where(eq(donation_tributes.donation_id, first_json.id));
    expect(row?.notif_msg).toBe("First note");
  });
});

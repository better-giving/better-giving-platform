import crypto from "node:crypto";
import { is_custom, tokens_list } from "@better-giving/crypto";
import { eq, ne } from "drizzle-orm";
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
import { NowpaymentsError, NowpaymentsNotPayableError } from "@/nowpayments";
import { create_payment as np_payment_example } from "@/nowpayments/fixtures/examples";
import { is_deposit_chain } from "$/deposit-addr";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const np_mock = vi.hoisted(() => ({
  min_amount: vi.fn(),
  estimate: vi.fn(),
  invoice: vi.fn(),
  payment_invoice: vi.fn(),
  find_payment: vi.fn(),
  get_payment: vi.fn(),
}));
const coingecko = vi.hoisted(() => vi.fn());
const send_alert = vi.hoisted(() => vi.fn(async () => new Response()));
const fiat_alert = vi.hoisted(() => vi.fn(async () => new Response()));

vi.mock("$/env", async (importOriginal) => {
  const m = await importOriginal<typeof import("$/env")>();
  return {
    ...m,
    nowpayments: {
      ...m.nowpayments,
      ipn_secret: "ipn-secret",
      simulate: false,
    },
  };
});
vi.mock("$/kit/queue", () => ({
  schedule: vi.fn(async () => {}),
  enqueue: vi.fn(async () => {}),
}));
vi.mock("$/kit/nowpayments", () => ({ np: np_mock }));
vi.mock("$/email", () => ({
  send_email: vi.fn(async () => ({ data: { id: "email-1" } })),
}));
vi.mock("$/kit/coingecko", () => ({ coingecko }));
vi.mock("$/kit/slack", () => ({
  aws_monitor: { send_alert },
  fiat_monitor: { send_alert: fiat_alert },
}));
vi.mock("#/errors/report", () => ({
  report_error: vi.fn(),
  report_degraded: vi.fn(),
  report_null: () => null,
  report_resp: (err: unknown) => {
    throw err;
  },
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

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { donations } = await import("$/pg/schema/donation");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { partner_events, partner_keys, partner_payments, partner_tenants } =
  await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { mint_key } = await import("$/partner/keys");
const { reconcile_events } = await import("$/partner/reconcile");
const { action } = await import("./api.partner.v1.payments");
const { loader: read } = await import("./api.partner.v1.payments_.$id");
const { action: ipn_action } = await import("./api.nowpayments-webhook/route");

type Db = Parameters<typeof mint_key>[0];
const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

const DAY_MS = 24 * 3600_000;
/** nowpayments' own expiry for the address, a day from now */
const VALID_UNTIL = new Date(Date.now() + DAY_MS).toISOString();

/** 0.05 BTC at $20,000 a coin, a $5 minimum */
const quote_btc = () => {
  np_mock.min_amount.mockResolvedValue({ min: 0.00025, min_usd: 5 });
  np_mock.estimate.mockResolvedValue({ usdpu: 20_000 });
  np_mock.invoice.mockResolvedValue({ id: "inv-1" });
  np_mock.payment_invoice.mockResolvedValue({
    ...np_payment_example,
    payment_id: "5745459419",
    pay_address: "bc1q-deposit",
    pay_amount: 0.0003,
    pay_currency: "btc",
    payin_extra_id: null,
    created_at: new Date().toISOString(),
    valid_until: VALID_UNTIL,
  });
};

beforeEach(async () => {
  vi.clearAllMocks();
  quote_btc();
  await db().delete(partner_events);
  await db().delete(partner_payments);
  await db().delete(donations);
  await db().delete(rate_limit_windows);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(npos);
  await db().delete(user);
});

const seed = async () => {
  const staff = (await seed_user(db(), "ada@test.com"))!;
  const npo = (await seed_npo(db(), {
    registration_number: "EIN-CRYPTO",
    donate_methods: ["stripe", "crypto"],
  }))!;
  const key = await mint_key(db() as unknown as Db, {
    npo_id: npo.id,
    minted_by: staff.id,
  });
  return { npo, key };
};

/** $6 in all: a $5 gift, its 10¢ cover, an 80¢ contribution and its 10¢ */
const body = (patch: Record<string, unknown> = {}) => ({
  gift_id: "gift-c1",
  amount: {
    gift: 500,
    gift_fee_cover: 10,
    contribution: 80,
    contribution_fee_cover: 10,
  },
  currency: "USD",
  method: "crypto",
  coin: "BTC",
  contribution_offered: true,
  deployment_origin: "https://giving.example.org",
  donor: { email: "donor@example.org", first_name: "Dee" },
  form: { id: "form-1", name: "Give" },
  ...patch,
});

const post = (
  token: string,
  payload: unknown,
  headers: Record<string, string> = {}
) =>
  action({
    request: new Request("https://app.test/api/partner/v1/payments", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        ...headers,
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

const sort_deep = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sort_deep)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sort_deep((v as any)[k])])
        )
      : v;

/** a signed ipn, as nowpayments posts it, its own record saying the same */
const ipn = (payload: Record<string, unknown>) => {
  const {
    fee: _fee,
    actually_paid_at_fiat: _fiat,
    parent_payment_id,
    ...record
  } = payload;
  np_mock.get_payment.mockResolvedValueOnce({
    ...record,
    ...(parent_payment_id != null && { parent_payment_id }),
  });
  return ipn_action({
    request: new Request("https://app.test/api/nowpayments-webhook", {
      method: "POST",
      body: JSON.stringify(payload),
      headers: {
        "x-nowpayments-sig": crypto
          .createHmac("sha512", "ipn-secret")
          .update(JSON.stringify(sort_deep(payload)))
          .digest("hex"),
      },
    }),
  } as never) as Promise<Response>;
};

/** the deposit's payment, 10% over the 0.0003 BTC asked */
const finished = (order_id: string, o: Record<string, unknown> = {}) => ({
  payment_id: 5745459419,
  parent_payment_id: null,
  invoice_id: 1,
  order_id,
  payment_status: "finished",
  pay_amount: 0.0003,
  pay_currency: "btc",
  actually_paid: 0.00033,
  actually_paid_at_fiat: 6.6,
  outcome_amount: 6.4,
  outcome_currency: "usdc",
  fee: {
    currency: "usdc",
    depositFee: 0.1,
    serviceFee: 0.05,
    withdrawalFee: 0,
  },
  ...o,
});

/** the payment events, in order; readiness writes availability ones too */
const event_rows = async () =>
  (await db().select().from(partner_events).orderBy(partner_events.seq))
    .filter((e) => e.type.startsWith("payment."))
    .map((e) => ({ type: e.type, data: e.data }));

/** as if the request died with its deposit kept and its answer unrecorded,
 * and stayed so past the deposit's watch */
const died_unanswered_after_lapse = async () => {
  const [row] = await db().select().from(partner_payments);
  await db()
    .update(partner_payments)
    .set({
      response: null,
      provider_state: {
        ...row!.provider_state,
        deposit: {
          ...row!.provider_state!.deposit!,
          valid_until: "2026-11-01T00:00:00.000Z",
        },
      },
      claimed_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    });
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("POST /payments, crypto", () => {
  test("a nowpayments coin answers the deposit platform minted, priced at the dollars sent", async () => {
    const { key } = await seed();

    const res = await post(key.key, body());

    expect(res.status).toBe(200);
    const answer = await res.json();
    expect(answer).toEqual({
      id: expect.stringMatching(UUID),
      client: { provider: "crypto", token: answer.id },
      deposit: {
        address: "bc1q-deposit",
        memo: null,
        coin: "BTC",
        network: "btc",
        coin_amount: "0.0003",
        // the gift and its cover: 510 of the 600 cents
        gift_coin_amount: "0.000255",
        valid_until: VALID_UNTIL,
      },
    });
    const [invoice] = np_mock.invoice.mock.calls[0]!;
    expect(invoice).toMatchObject({
      price_amount: 6,
      price_currency: "usd",
      pay_currency: "BTC",
      order_id: answer.id,
    });
    const [row] = await db().select().from(donations);
    expect(row).toMatchObject({
      id: answer.id,
      status: "intent",
      currency: "BTC",
      via: "crypto:btc",
      via_extra: "5745459419",
      source: "partner-api",
    });
  });

  test("a nowpayments deposit with no valid_until is watched the 7-day floating window, not until the rate estimate lapses", async () => {
    const { key } = await seed();
    const created_at = new Date().toISOString();
    const { valid_until: _, ...no_expiry } = np_payment_example as Record<
      string,
      unknown
    >;
    np_mock.payment_invoice.mockResolvedValueOnce({
      ...no_expiry,
      payment_id: "5745459419",
      pay_amount: 0.0003,
      created_at,
      expiration_estimate_date: new Date(
        Date.parse(created_at) + DAY_MS
      ).toISOString(),
    });

    const res = await post(key.key, body());

    expect(res.status).toBe(200);
    const { deposit } = await res.json();
    expect(deposit.valid_until).toBe(
      new Date(Date.parse(created_at) + 7 * DAY_MS).toISOString()
    );
  });

  test("a valid_until that isn't a date is watched the 7-day window, not refused once the payment exists", async () => {
    const { key } = await seed();
    const created_at = new Date().toISOString();
    np_mock.payment_invoice.mockResolvedValueOnce({
      ...np_payment_example,
      payment_id: "5745459419",
      pay_amount: 0.0003,
      created_at,
      // the collection's own sample value
      valid_until: "valid_until_timestamp",
    });

    const res = await post(key.key, body());

    expect(res.status).toBe(200);
    expect((await res.json()).deposit.valid_until).toBe(
      new Date(Date.parse(created_at) + 7 * DAY_MS).toISOString()
    );
    expect(np_mock.payment_invoice).toHaveBeenCalledTimes(1);
  });

  test("a large deposit is quoted as nowpayments' pay_amount, never a binary-noise figure under it", async () => {
    const { key } = await seed();
    np_mock.payment_invoice.mockResolvedValueOnce({
      ...np_payment_example,
      payment_id: "5745459419",
      pay_amount: 5000000.1235,
      created_at: new Date().toISOString(),
      valid_until: VALID_UNTIL,
    });

    const res = await post(key.key, body());

    expect(res.status).toBe(200);
    expect((await res.json()).deposit.coin_amount).toBe("5000000.1235");
  });

  test("a custom token's deposit is platform's own address, priced off coingecko and watched for 7 days", async () => {
    const { key } = await seed();
    const t = tokens_list.find(
      (x) => is_custom(x.id) && is_deposit_chain(x.network)
    )!;
    coingecko.mockResolvedValueOnce(Response.json({ [t.cg_id]: { usd: 2 } }));

    const res = await post(key.key, body({ coin: t.code }));

    expect(res.status).toBe(200);
    const { id, deposit } = await res.json();
    expect(deposit).toMatchObject({
      coin: t.code,
      network: t.network,
      memo: null,
      coin_amount: "3",
      gift_coin_amount: "2.55",
    });
    const watched = Date.parse(deposit.valid_until) - Date.now();
    expect(watched).toBeGreaterThan(7 * 24 * 3600_000 - 60_000);
    expect(watched).toBeLessThanOrEqual(7 * 24 * 3600_000);
    expect(np_mock.invoice).not.toHaveBeenCalled();
    const [row] = await db().select().from(donations);
    expect(row).toMatchObject({
      id,
      status: "intent",
      currency: t.code,
      via_extra: id,
    });
  });

  test("a custom token whose price lookup fails answers 503 with Retry-After and frees the gift_id", async () => {
    const { key } = await seed();
    const t = tokens_list.find(
      (x) => is_custom(x.id) && is_deposit_chain(x.network)
    )!;
    coingecko.mockRejectedValueOnce(new TypeError("fetch failed"));
    coingecko.mockResolvedValueOnce(new Response("<html>busy</html>"));

    const thrown = await post(key.key, body({ coin: t.code }));
    const garbled = await post(key.key, body({ coin: t.code }));

    for (const res of [thrown, garbled]) {
      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("5");
    }
    expect(await db().select().from(partner_payments)).toEqual([]);
    expect(await db().select().from(donations)).toEqual([]);
  });

  test("a repeated gift_id answers its first deposit with no second payment or donation; another coin, amount or keyed body is a conflict", async () => {
    const { key } = await seed();
    const keyed = { "idempotency-key": "key-c1" };

    const first = await post(key.key, body(), keyed);
    const answer = await first.json();
    const again = await post(key.key, body(), keyed);
    const other_coin = await post(key.key, body({ coin: "ETH" }));
    const other_amount = await post(
      key.key,
      body({
        amount: {
          gift: 900,
          gift_fee_cover: 10,
          contribution: 80,
          contribution_fee_cover: 10,
        },
      })
    );
    const key_reused = await post(key.key, body({ gift_id: "gift-c2" }), keyed);

    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(answer);
    for (const res of [other_coin, other_amount, key_reused]) {
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "idempotency_conflict" });
    }
    expect(np_mock.invoice).toHaveBeenCalledTimes(1);
    expect(np_mock.payment_invoice).toHaveBeenCalledTimes(1);
    expect(await db().select({ id: donations.id }).from(donations)).toEqual([
      { id: answer.id },
    ]);
  });

  test("a request that died after its deposit was made answers that deposit on the retry", async () => {
    const { key } = await seed();
    const first = await (await post(key.key, body())).json();
    // as if it died once the deposit was kept, before the donation and answer
    await db()
      .update(partner_payments)
      .set({
        response: null,
        claimed_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      });
    await db().delete(donations);

    const retry = await post(key.key, body());

    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(first);
    expect(np_mock.payment_invoice).toHaveBeenCalledTimes(1);
    const rows = await db().select({ id: donations.id }).from(donations);
    expect(rows).toEqual([{ id: first.id }]);
  });

  test("a retry whose kept deposit is no longer watched never answers that address: the gift_id gets a new deposit", async () => {
    const { key } = await seed();
    const first = await (await post(key.key, body())).json();
    await died_unanswered_after_lapse();

    const lapsed = await post(key.key, body());
    const retry = await post(key.key, body());

    expect(lapsed.status).toBe(503);
    expect(lapsed.headers.get("retry-after")).toBe("5");
    expect(retry.status).toBe(200);
    const fresh = await retry.json();
    expect(fresh.id).not.toBe(first.id);
    expect(fresh.deposit.valid_until).toBe(VALID_UNTIL);
    expect(np_mock.payment_invoice).toHaveBeenCalledTimes(2);
    const [old] = await db()
      .select({ status: donations.status })
      .from(donations)
      .where(eq(donations.id, first.id));
    expect(old?.status).toBe("failed");
  });

  test("under the pair's minimum is refused with the smallest charge, before nowpayments makes anything", async () => {
    const { key } = await seed();
    const small = {
      gift: 300,
      gift_fee_cover: 0,
      contribution: 0,
      contribution_fee_cover: 0,
    };

    const res = await post(key.key, body({ amount: small }));

    expect(res.status).toBe(422);
    // the $5 pair minimum and its 3% spread, at nowpayments' $20,000
    expect(await res.json()).toMatchObject({
      code: "below_minimum",
      minimum_minor: 515,
    });
    expect(np_mock.invoice).not.toHaveBeenCalled();
    // the gift id is free for a larger gift
    expect(await db().select().from(partner_payments)).toEqual([]);
  });

  test("a conversion that lands under the pair floor names the minimum at that conversion, which the request doesn't meet", async () => {
    const { key } = await seed();
    // $6 converted to 0.0002 BTC, under the 0.00025 floor the estimate cleared
    np_mock.payment_invoice.mockResolvedValueOnce({
      ...np_payment_example,
      payment_id: "5745459419",
      pay_amount: 0.0002,
      valid_until: VALID_UNTIL,
    });

    const res = await post(key.key, body());

    expect(res.status).toBe(422);
    // the floor and its 3% spread, 0.0002575 BTC, at 0.0002 BTC per $6
    expect(await res.json()).toMatchObject({
      code: "below_minimum",
      minimum_minor: 773,
    });
    expect(await db().select().from(partner_payments)).toEqual([]);
  });

  test("nowpayments refusing the api key is a 502 with no Retry-After, alerted, and frees the gift_id", async () => {
    const { key } = await seed();
    np_mock.min_amount.mockRejectedValueOnce(
      new NowpaymentsError(
        403,
        '{"message":"Invalid api key"}',
        "v1/min-amount"
      )
    );

    const refused = await post(key.key, body());

    expect(refused.status).toBe(502);
    expect(refused.headers.get("retry-after")).toBeNull();
    expect(await refused.json()).toMatchObject({ code: "provider_error" });
    expect(fiat_alert).toHaveBeenCalledTimes(1);
    expect(np_mock.invoice).not.toHaveBeenCalled();
    expect((await post(key.key, body())).status).toBe(200);
  });

  test("a coin readiness doesn't list, or one nowpayments won't take now, is coin_not_accepted", async () => {
    const { key } = await seed();

    const unknown = await post(key.key, body({ coin: "NOTACOIN" }));
    np_mock.min_amount.mockRejectedValueOnce(
      new NowpaymentsNotPayableError("btc is not payable")
    );
    const disabled = await post(key.key, body({ gift_id: "gift-c2" }));

    expect(unknown.status).toBe(422);
    expect(await unknown.json()).toMatchObject({ code: "coin_not_accepted" });
    expect(disabled.status).toBe(422);
    expect(await disabled.json()).toMatchObject({ code: "coin_not_accepted" });
    expect(np_mock.invoice).not.toHaveBeenCalled();
    expect(await db().select().from(partner_payments)).toEqual([]);
  });
});

describe("a crypto payment's deposit", () => {
  test("settles with platform's amounts: the four parts restated at what arrived, valued at arrival", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();

    const res = await ipn(finished(id));

    expect(res.status).toBe(200);
    // 0.00033 BTC at $20,000 is $6.60 of the $6 asked
    const restated = {
      gift: 550,
      gift_fee_cover: 11,
      contribution: 88,
      contribution_fee_cover: 11,
    };
    const arrival = {
      coin: "BTC",
      coin_amount: "0.00033",
      valued_by: "arrival_rate",
      repeat_of: null,
    };
    const payment = await (await get(key.key, id)).json();
    expect(payment).toMatchObject({
      id,
      gift_id: "gift-c1",
      status: "succeeded",
      method: "crypto",
      amount: restated,
      currency: "USD",
      arrival,
    });
    expect(await event_rows()).toEqual([
      { type: "payment.settled", data: payment },
    ]);
  });

  test("an underpayment still settles, its four parts restated down to what arrived", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();

    // 0.00015 BTC at $20,000 is $3 of the $6 asked
    const res = await ipn(
      finished(id, { payment_status: "partially_paid", actually_paid: 0.00015 })
    );

    expect(res.status).toBe(200);
    const payment = await (await get(key.key, id)).json();
    expect(payment).toMatchObject({
      id,
      status: "succeeded",
      amount: {
        gift: 250,
        gift_fee_cover: 5,
        contribution: 40,
        contribution_fee_cover: 5,
      },
      arrival: {
        coin: "BTC",
        coin_amount: "0.00015",
        valued_by: "arrival_rate",
        repeat_of: null,
      },
    });
    expect(await event_rows()).toEqual([
      { type: "payment.settled", data: payment },
    ]);
  });

  test("with no live rate at arrival, it settles at the quote's rate and says processor_estimate", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    np_mock.estimate.mockRejectedValueOnce(new Error("btc is not payable"));

    expect((await ipn(finished(id))).status).toBe(200);

    const payment = await (await get(key.key, id)).json();
    expect(payment).toMatchObject({
      status: "succeeded",
      // 0.00033 BTC at the quote's $20,000
      amount: {
        gift: 550,
        gift_fee_cover: 11,
        contribution: 88,
        contribution_fee_cover: 11,
      },
      arrival: { coin_amount: "0.00033", valued_by: "processor_estimate" },
    });
  });

  test("a second deposit to the address is a payment of its own, naming the first in repeat_of, once", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    await ipn(finished(id));
    // $3 more, to the same address
    const repeat = finished(id, {
      payment_id: 5745459420,
      parent_payment_id: 5745459419,
      actually_paid: 0.00015,
    });

    expect((await ipn(repeat)).status).toBe(200);
    expect((await ipn(repeat)).status).toBe(200);

    const [own] = await db()
      .select({ id: donations.id })
      .from(donations)
      .where(ne(donations.id, id));
    const second = await (await get(key.key, own!.id)).json();
    expect(second).toMatchObject({
      id: own!.id,
      gift_id: "gift-c1",
      status: "succeeded",
      amount: {
        gift: 250,
        gift_fee_cover: 5,
        contribution: 40,
        contribution_fee_cover: 5,
      },
      arrival: {
        coin: "BTC",
        coin_amount: "0.00015",
        valued_by: "arrival_rate",
        repeat_of: id,
      },
    });
    expect((await event_rows()).map((e) => [e.type, e.data.id])).toEqual([
      ["payment.settled", id],
      ["payment.settled", own!.id],
    ]);
  });

  test("a second deposit with no live rate at arrival settles at the first's rate and says processor_estimate", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    await ipn(finished(id));
    // the coin toggled off after the donor sent it: every estimate refuses
    np_mock.estimate.mockRejectedValue(new Error("btc is not payable"));

    const res = await ipn(
      finished(id, {
        payment_id: 5745459420,
        parent_payment_id: 5745459419,
        actually_paid: 0.00015,
      })
    );

    expect(res.status).toBe(200);
    const [own] = await db()
      .select({ id: donations.id })
      .from(donations)
      .where(ne(donations.id, id));
    expect(await (await get(key.key, own!.id)).json()).toMatchObject({
      status: "succeeded",
      // 0.00015 BTC at the first deposit's $20,000
      amount: {
        gift: 250,
        gift_fee_cover: 5,
        contribution: 40,
        contribution_fee_cover: 5,
      },
      arrival: {
        coin_amount: "0.00015",
        valued_by: "processor_estimate",
        repeat_of: id,
      },
    });
  });

  test("a deposit arriving after the sweep told payment.expired still settles, and is told as payment.settled", async () => {
    const { key } = await seed();
    const answer = await (await post(key.key, body())).json();
    await db()
      .update(partner_payments)
      .set({
        response: {
          ...answer,
          deposit: {
            ...answer.deposit,
            valid_until: "2026-11-01T00:00:00.000Z",
          },
        },
      });
    await reconcile_events(db() as unknown as Db);

    expect((await ipn(finished(answer.id))).status).toBe(200);

    expect(await (await get(key.key, answer.id)).json()).toMatchObject({
      status: "succeeded",
      arrival: { coin_amount: "0.00033" },
    });
    expect((await event_rows()).map((e) => [e.type, e.data.status])).toEqual([
      ["payment.expired", "cancelled"],
      ["payment.settled", "succeeded"],
    ]);
  });

  test("one whose answer was never sent closes on the sweep once lapsed, freeing its gift_id, with no event for an id the site never had", async () => {
    const { key } = await seed();
    const first = await (await post(key.key, body())).json();
    await died_unanswered_after_lapse();

    await reconcile_events(db() as unknown as Db);

    const [old] = await db()
      .select({ status: donations.status })
      .from(donations)
      .where(eq(donations.id, first.id));
    expect(old?.status).toBe("expired");
    expect(await db().select().from(partner_payments)).toEqual([]);
    expect(await event_rows()).toEqual([]);
    expect((await post(key.key, body())).status).toBe(200);
  });

  test("one nowpayments expired is told as deposit_expired, not recovered, when the sweep writes its event", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    await ipn(finished(id, { payment_status: "expired", actually_paid: 0 }));

    await reconcile_events(db() as unknown as Db);

    expect(await event_rows()).toEqual([
      {
        type: "payment.expired",
        data: expect.objectContaining({
          id,
          status: "cancelled",
          reason: "deposit_expired",
        }),
      },
    ]);
  });

  test("one nowpayments expired is told payment.expired live with reason deposit_expired, once across redeliveries and the sweep", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    const expired = finished(id, {
      payment_status: "expired",
      actually_paid: 0,
    });

    expect((await ipn(expired)).status).toBe(200);
    const live = await event_rows();
    expect((await ipn(expired)).status).toBe(200);
    await reconcile_events(db() as unknown as Db);

    expect(live).toEqual([
      {
        type: "payment.expired",
        data: expect.objectContaining({
          id,
          status: "cancelled",
          reason: "deposit_expired",
        }),
      },
    ]);
    expect(await event_rows()).toEqual(live);
  });

  test("one nowpayments refunded before it settled reads failed, with no arrival, and is told payment.failed refunded_before_settle, never settled", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();

    const res = await ipn(finished(id, { payment_status: "refunded" }));
    await reconcile_events(db() as unknown as Db);

    expect(res.status).toBe(200);
    const payment = await (await get(key.key, id)).json();
    expect(payment).toMatchObject({ id, status: "failed" });
    expect(payment).not.toHaveProperty("arrival");
    expect(await event_rows()).toEqual([
      {
        type: "payment.failed",
        data: { ...payment, reason: "refunded_before_settle" },
      },
    ]);
  });

  test("one nowpayments failed is told payment.failed live with reason payment_failed, once across redeliveries and the sweep", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    // $0.20 in BTC, less than twice the $0.15 fee: too little to reprocess
    const failed = finished(id, {
      payment_status: "failed",
      actually_paid: 0.00001,
      actually_paid_at_fiat: 0.2,
    });

    expect((await ipn(failed)).status).toBe(200);
    const live = await event_rows();
    expect((await ipn(failed)).status).toBe(200);
    await reconcile_events(db() as unknown as Db);

    expect(live).toEqual([
      {
        type: "payment.failed",
        data: expect.objectContaining({
          id,
          status: "failed",
          reason: "payment_failed",
        }),
      },
    ]);
    expect(await event_rows()).toEqual(live);
  });

  test("a failed ipn on a donation no partner made fails it and writes no event", async () => {
    const { key } = await seed();
    const { id } = await (await post(key.key, body())).json();
    await db().delete(partner_payments);

    const res = await ipn(
      finished(id, {
        payment_status: "failed",
        actually_paid: 0.00001,
        actually_paid_at_fiat: 0.2,
      })
    );

    expect(res.status).toBe(200);
    const [row] = await db()
      .select({ status: donations.status })
      .from(donations)
      .where(eq(donations.id, id));
    expect(row?.status).toBe("failed");
    expect(await event_rows()).toEqual([]);
  });

  test("one nobody paid by valid_until expires on the partner sweep, told once; one still watched or arriving stays", async () => {
    const { key } = await seed();
    const past = { valid_until: "2026-11-01T00:00:00.000Z" };
    const lapsed = await (await post(key.key, body())).json();
    np_mock.payment_invoice.mockResolvedValueOnce({
      ...np_payment_example,
      ...past,
      payment_id: "5745459421",
      pay_amount: 0.0003,
    });
    const arriving = await (
      await post(key.key, body({ gift_id: "gift-c2" }))
    ).json();
    np_mock.payment_invoice.mockResolvedValueOnce({
      ...np_payment_example,
      valid_until: "2099-01-01T00:00:00.000Z",
      payment_id: "5745459422",
      pay_amount: 0.0003,
    });
    const watched = await (
      await post(key.key, body({ gift_id: "gift-c3" }))
    ).json();
    // the first one's window has passed too, and the second's deposit is confirming
    await db()
      .update(partner_payments)
      .set({ response: { ...lapsed, deposit: { ...lapsed.deposit, ...past } } })
      .where(eq(partner_payments.donation_id, lapsed.id));
    await ipn(
      finished(arriving.id, {
        payment_id: 5745459421,
        payment_status: "confirming",
      })
    );

    await reconcile_events(db() as unknown as Db);
    await reconcile_events(db() as unknown as Db);

    const status = async (id: string) =>
      (await (await get(key.key, id)).json()).status;
    expect(await status(lapsed.id)).toBe("cancelled");
    expect(await status(arriving.id)).toBe("pending");
    expect(await status(watched.id)).toBe("pending");
    expect(await event_rows()).toEqual([
      {
        type: "payment.expired",
        data: expect.objectContaining({
          id: lapsed.id,
          status: "cancelled",
          reason: "deposit_expired",
        }),
      },
    ]);
  });
});

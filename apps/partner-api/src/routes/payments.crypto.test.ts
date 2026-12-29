import { is_custom, tokens_list } from "@better-giving/crypto";
import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { NowpaymentsError, NowpaymentsNotPayableError } from "@/nowpayments";
import { create_payment as np_payment_example } from "@/nowpayments/fixtures/examples";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { is_deposit_chain } from "$/deposit-addr";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const np_mock = vi.hoisted(() => ({
  min_amount: vi.fn(),
  estimate: vi.fn(),
  invoice: vi.fn(),
  payment_invoice: vi.fn(),
  find_payment: vi.fn(),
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
vi.mock("@/errors/report", () => ({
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
const { donation_tributes, donations } = await import("$/pg/schema/donation");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { partner_events, partner_keys, partner_payments, partner_tenants } =
  await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { mint_key } = await import("$/partner/keys");
const { reconcile_events } = await import("$/partner/reconcile");
const { donation_get } = await import("$/pg/queries/donation");
const { action } = await import("./payments");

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
      // the dollars asked, whatever the coin's own rate
      amount_usd: {
        gift: 500,
        gift_fee_cover: 10,
        contribution: 80,
        contribution_fee_cover: 10,
      },
      usd_per_unit: "1",
      client: { provider: "crypto", token: answer.id },
      deposit: {
        address: "bc1q-deposit",
        memo: null,
        coin: "BTC",
        network: "btc",
        network_name: "Bitcoin",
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

  test("saves donor.address on a crypto donation", async () => {
    const { key } = await seed();

    const res = await post(
      key.key,
      body({
        donor: {
          email: "donor@example.org",
          first_name: "Ada",
          address: {
            street: "123 Main St",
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
    const don = await donation_get(id);
    expect(don).toMatchObject({
      from_addr_street: "123 Main St",
      from_addr_city: "Austin",
      from_addr_state: "TX",
      from_addr_zip_code: "78701",
      from_addr_country: "United States",
    });
  });

  test("saves tribute.notify.message on a crypto donation", async () => {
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
            message: "  Happy birthday!  ",
          },
        },
      })
    );

    expect(res.status).toBe(200);
    const { id } = await res.json();
    const [row] = await db()
      .select()
      .from(donation_tributes)
      .where(eq(donation_tributes.donation_id, id));
    expect(row).toMatchObject({
      name: "Rose Alvarez",
      notif_email: "mary@example.org",
      notif_fullname: "Mary Johnson",
      notif_msg: "Happy birthday!",
    });
  });
});

describe("a crypto payment's deposit", () => {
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
});

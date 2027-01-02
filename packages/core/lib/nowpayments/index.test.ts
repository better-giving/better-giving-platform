import { afterEach, describe, expect, it, vi } from "vitest";
import {
  estimate_price,
  min_amount,
  with_decimal_strings,
} from "./fixtures/examples";
import {
  is_coin_refusal,
  Nowpayments,
  NowpaymentsError,
  NowpaymentsNotPayableError,
  NowpaymentsRelayError,
} from "./index";

const client = new Nowpayments({
  baseUrl: "https://api-sandbox.nowpayments.io",
  apiToken: "key",
});

const fetch_mock = () => vi.spyOn(globalThis, "fetch");
/** for a client given its own `fetch`: a fall back to the global one rejects
 * instead of going out */
const no_global_fetch = () =>
  fetch_mock().mockRejectedValue(new Error("global fetch"));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("nowpayments client", () => {
  it("sends through the fetch it is given instead of the global one", async () => {
    const global_fetch = no_global_fetch();
    const relay = vi.fn(
      async (_req: Request) =>
        new Response('{"currencies":["btc"]}', { status: 200 })
    );
    const via_relay = new Nowpayments({
      baseUrl: "https://np.invalid/v1",
      apiToken: "key",
      fetch: relay,
    });

    expect(await via_relay.currencies()).toEqual(["btc"]);
    expect(global_fetch).not.toHaveBeenCalled();
    const req = relay.mock.calls[0][0];
    expect(req.url).toBe("https://np.invalid/v1/currencies");
    expect(req.headers.get("x-api-key")).toBe("key");
  });

  it("a failure the relay answers itself is neither a coin refusal nor an unknown payment", async () => {
    no_global_fetch();
    const relay_404 = () =>
      new Response('{"message":"relay: no such route"}', {
        status: 404,
        headers: { "x-nowpayments-relay-error": "1" },
      });
    const via_relay = new Nowpayments({
      baseUrl: "https://np.invalid/v1",
      apiToken: "key",
      fetch: async () => relay_404(),
    });

    const err = await via_relay.estimate("btc").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NowpaymentsRelayError);
    expect((err as NowpaymentsRelayError).http_status).toBe(404);
    expect(is_coin_refusal(err)).toBe(false);
    // not "no such payment": the relay never asked nowpayments
    await expect(via_relay.find_payment(777)).rejects.toBeInstanceOf(
      NowpaymentsRelayError
    );
  });

  it("nowpayments' own 404 through the relay still reads as a refusal", async () => {
    no_global_fetch();
    const via_relay = new Nowpayments({
      baseUrl: "https://np.invalid/v1",
      apiToken: "key",
      fetch: async () =>
        new Response('{"message":"currency disabled"}', { status: 404 }),
    });
    const err = await via_relay.estimate("btc").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NowpaymentsError);
    expect(is_coin_refusal(err)).toBe(true);
  });

  it("a truncated 200 body surfaces as NowpaymentsRelayError", async () => {
    no_global_fetch();
    const via_relay = new Nowpayments({
      baseUrl: "https://np.invalid/v1",
      apiToken: "key",
      fetch: async () =>
        new Response('{"currencies":["btc"', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    const err = await via_relay.currencies().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NowpaymentsRelayError);
    expect((err as NowpaymentsRelayError).http_status).toBe(200);
    expect((err as NowpaymentsRelayError).cause).toBeInstanceOf(SyntaxError);
    expect(is_coin_refusal(err)).toBe(false);
    await expect(via_relay.find_payment(777)).rejects.toBeInstanceOf(
      NowpaymentsRelayError
    );
  });

  it("a disabled currency is an error carrying the status and body", async () => {
    fetch_mock().mockResolvedValueOnce(
      new Response('{"message":"currency disabled"}', { status: 400 })
    );
    const err = await client
      .invoice({
        price_amount: 10,
        price_currency: "usd",
        pay_currency: "eth",
        ipn_callback_url: "https://x/api/nowpayments-webhook",
        order_id: "o-1",
        order_description: "d",
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NowpaymentsError);
    expect((err as NowpaymentsError).http_status).toBe(400);
    expect((err as NowpaymentsError).body).toBe(
      '{"message":"currency disabled"}'
    );
  });

  it("an unknown payment is null", async () => {
    fetch_mock().mockResolvedValueOnce(
      new Response('{"message":"payment not found"}', { status: 404 })
    );
    expect(await client.find_payment(777)).toBeNull();
  });

  it("a nowpayments outage while loading a payment is an error", async () => {
    fetch_mock().mockResolvedValueOnce(new Response("", { status: 503 }));
    const err = await client.find_payment(777).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NowpaymentsError);
    expect((err as NowpaymentsError).http_status).toBe(503);
  });

  // Get estimated price, 200. 3999.5 USD buys 0.17061637 BTC.
  it.each([
    ["json numbers", estimate_price],
    [
      "decimal strings",
      with_decimal_strings(estimate_price, ["amount_from", "estimated_amount"]),
    ],
  ])("a documented estimate quoted as %s prices the token", async (_, body) => {
    fetch_mock().mockResolvedValueOnce(Response.json(body));
    expect(await client.estimate("btc")).toEqual({ usdpu: 23441.478681090215 });
  });

  // Get the minimum payment amount, 200.
  it.each([
    ["json numbers", min_amount],
    [
      "decimal strings",
      with_decimal_strings(min_amount, ["min_amount", "fiat_equivalent"]),
    ],
  ])(
    "a documented minimum quoted as %s is the pair minimum",
    async (_, body) => {
      fetch_mock().mockResolvedValueOnce(Response.json(body));
      expect(await client.min_amount("eth")).toEqual({
        min: 0.0078999,
        min_usd: 35.40626584,
      });
    }
  );

  // Get available currencies, 200, cut short.
  it("the documented currency list is its codes", async () => {
    fetch_mock().mockResolvedValueOnce(
      Response.json({ currencies: ["btg", "eth", "xmr"] })
    );
    expect(await client.currencies()).toEqual(["btg", "eth", "xmr"]);
  });

  it.each([
    ["no list", { message: "ok" }],
    // what the same endpoint answers with `fixed_rate=true`
    ["entries that aren't codes", { currencies: [{ currency: "eth" }] }],
  ])("a currency answer with %s is an error", async (_, body) => {
    fetch_mock().mockResolvedValueOnce(Response.json(body));
    await expect(client.currencies()).rejects.toThrow("not a list of codes");
  });

  it("asks for the minimum to the account's payout coin, usdc on base", async () => {
    const fetch = fetch_mock().mockResolvedValueOnce(Response.json(min_amount));
    await client.min_amount("eth");

    const url = new URL((fetch.mock.calls[0][0] as Request).url);
    expect(url.pathname).toBe("/v1/min-amount");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      currency_from: "eth",
      currency_to: "usdcbase",
      fiat_equivalent: "usd",
    });
  });

  it.each([
    ["estimate", "a zero amount", { amount_from: 100, estimated_amount: 0 }],
    ["estimate", "a missing amount", { amount_from: 100 }],
    [
      "estimate",
      "a negative amount",
      { amount_from: 100, estimated_amount: -1 },
    ],
    [
      "estimate",
      "a non-numeric amount",
      { amount_from: 100, estimated_amount: "nope" },
    ],
    [
      "estimate",
      "a hex amount",
      { amount_from: 100, estimated_amount: "0x10" },
    ],
    [
      "estimate",
      "an exponent amount",
      { amount_from: 100, estimated_amount: "1e5" },
    ],
    ["estimate", "an empty amount", { amount_from: 100, estimated_amount: "" }],
    [
      "estimate",
      "a whitespace amount",
      { amount_from: 100, estimated_amount: " " },
    ],
    [
      "estimate",
      "a padded amount",
      { amount_from: 100, estimated_amount: " 0.05" },
    ],
    ["min_amount", "no fiat equivalent", { min_amount: 0.001 }],
    [
      "min_amount",
      "a zero fiat equivalent",
      { min_amount: 0.001, fiat_equivalent: 0 },
    ],
    ["min_amount", "a zero minimum", { min_amount: 0, fiat_equivalent: 2 }],
    [
      "min_amount",
      "a non-numeric minimum",
      { min_amount: "nope", fiat_equivalent: 2 },
    ],
  ] as const)("%s rejects %s", async (method, _, body) => {
    fetch_mock().mockResolvedValueOnce(Response.json(body));
    const err = await client[method]("ETH").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NowpaymentsNotPayableError);
  });
});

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
const report_error = vi.hoisted(() => vi.fn());
const np = vi.hoisted(() => ({ min_amount: vi.fn(), estimate: vi.fn() }));
const coingecko = vi.hoisted(() => vi.fn());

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
vi.mock("$/kit/nowpayments", () => ({ np }));
vi.mock("$/kit/coingecko", () => ({ coingecko }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { mint_key } = await import("$/partner/keys");
const { NowpaymentsError, NowpaymentsNotPayableError } =
  await import("@/nowpayments");
const partner = await import("./tokens.$code.estimate");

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
  np.min_amount.mockReset();
  np.estimate.mockReset();
  coingecko.mockReset();
  await db().delete(rate_limit_windows);
  await db().delete(npos);
  await db().delete(user);
});

const seed_key = async () => {
  const staff = (await seed_user(db(), "ada@test.com"))!;
  const npo = (await seed_npo(db(), { registration_number: "EIN-EST" }))!;
  const key = await mint_key(as_db(db()), {
    npo_id: npo.id,
    minted_by: staff.id,
  });
  return { key: key.key, npo_id: npo.id };
};

const req = (code: string, token: string | null) =>
  new Request(`https://app.test/api/partner/v1/tokens/${code}/estimate`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

const get = (code: string, token: string | null) =>
  partner.loader({
    request: req(code, token),
    params: { code },
    context: {},
  } as never);

// a 0.0001 BTC pair minimum worth $5, at $50,000 a coin
const quote_btc = () => {
  np.min_amount.mockResolvedValue({ min: 0.0001, min_usd: 5 });
  np.estimate.mockResolvedValue({ usdpu: 50_000 });
};

describe("GET /api/partner/v1/tokens/:code/estimate", () => {
  test("answers a keyed request with the coin's price and minimum, for the caller to reuse 30 seconds", async () => {
    const { key } = await seed_key();
    quote_btc();

    const res = await get("BTC", key);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, max-age=30");
    const body = await res.json();
    // the minimum sits a little above the pair's, so the gift clears it
    expect(body).toEqual({ min: expect.closeTo(0.000103, 12), usdpu: 50_000 });
  });

  test("prices a custom token at coingecko's usd rate", async () => {
    const { key } = await seed_key();
    // answers only the simple-price query for the token's coingecko id
    coingecko.mockImplementation(async (url_fn: (x: URL) => URL) => {
      const url = url_fn(new URL("https://api.coingecko.com")).toString();
      const expected =
        "https://api.coingecko.com/api/v3/simple/price?ids=karate-combat&vs_currencies=usd";
      if (url !== expected) return new Response("not found", { status: 404 });
      return Response.json({ "karate-combat": { usd: 0.5 } });
    });

    const res = await get("KARATE-1", key);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ min: 2, usdpu: 0.5 });
    expect(np.estimate).not.toHaveBeenCalled();
  });

  test("answers the hosting binding's request, which carries no bearer key", async () => {
    const { npo_id } = await seed_key();
    quote_btc();
    const context = { npo_id };

    const res = await partner.loader({
      request: req("BTC", null),
      params: { code: "BTC" },
      context,
    } as never);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      min: expect.closeTo(0.000103, 12),
      usdpu: 50_000,
    });
  });

  test("answers a code no token has with not_found, and asks no provider", async () => {
    const { key } = await seed_key();

    for (const code of ["NOPE", "constructor"]) {
      const res = await get(code, key);
      expect([code, res.status]).toEqual([code, 404]);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect((await res.json()).code).toBe("not_found");
    }
    expect(np.min_amount).not.toHaveBeenCalled();
    expect(coingecko).not.toHaveBeenCalled();
  });

  test("answers a coin nowpayments won't take now with coin_not_accepted, and reports it", async () => {
    const { key } = await seed_key();
    np.estimate.mockResolvedValue({ usdpu: 0.1 });

    for (const refusal of [
      new NowpaymentsError(400, "Currency DOGE is not convertable", "/x"),
      new NowpaymentsNotPayableError("no quote"),
    ]) {
      np.min_amount.mockRejectedValueOnce(refusal);
      const res = await get("DOGE", key);

      expect(res.status).toBe(422);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect((await res.json()).code).toBe("coin_not_accepted");
      expect(report_error).toHaveBeenLastCalledWith(
        refusal,
        expect.objectContaining({ currency: "DOGE" })
      );
    }
  });

  test("answers a failed price provider with a reported 500", async () => {
    const { key } = await seed_key();
    np.min_amount.mockRejectedValue(new Error("nowpayments down"));
    np.estimate.mockResolvedValue({ usdpu: 50_000 });
    coingecko.mockResolvedValue(new Response("slow down", { status: 429 }));

    for (const code of ["BTC", "KARATE-1"]) {
      const res = await get(code, key);
      expect([code, res.status]).toEqual([code, 500]);
      expect((await res.json()).code).toBe("provider_error");
    }
    // coingecko's 429 is reported too, not dropped as the caller's fault
    expect(report_error).toHaveBeenCalledTimes(2);
    expect(report_error.mock.calls[1][0]).toBeInstanceOf(Error);
  });

  test("refuses a missing or unknown key before asking any provider", async () => {
    await seed_key();
    quote_btc();

    for (const token of [null, "pk_live_not-a-key"]) {
      const res = await get("BTC", token);
      expect([token, res.status]).toEqual([token, 401]);
      expect((await res.json()).code).toBe("key_invalid");
    }
    expect(np.min_amount).not.toHaveBeenCalled();
  });
});

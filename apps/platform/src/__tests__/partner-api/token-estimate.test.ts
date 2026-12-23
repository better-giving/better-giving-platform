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
const partner =
  await import("../../../../partner-api/src/routes/tokens.$code.estimate");
const pub = await import("#/routes/api.tokens.$code.estimate");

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

const req = (code: string, token: string | null, prefix = "/partner/v1") =>
  new Request(`https://app.test/api${prefix}/tokens/${code}/estimate`, {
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
  test("answers a keyed request with the public route's body, for the caller to reuse 30 seconds", async () => {
    const { key } = await seed_key();
    quote_btc();

    const res = await get("BTC", key);
    const public_res = await pub.loader({
      request: req("BTC", null, ""),
      params: { code: "BTC" },
    } as never);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, max-age=30");
    const body = await res.json();
    // the minimum sits a little above the pair's, so the gift clears it
    expect(body).toEqual({ min: expect.closeTo(0.000103, 12), usdpu: 50_000 });
    expect(public_res.status).toBe(200);
    // the public route's edge cache, unchanged by sharing its pricing
    expect(public_res.headers.get("cache-control")).toBe(
      "public, s-maxage=30, stale-while-revalidate=60"
    );
    expect(await public_res.json()).toEqual(body);
  });
});

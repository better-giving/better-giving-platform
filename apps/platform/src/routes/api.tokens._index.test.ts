import type { IToken } from "@better-giving/crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { doc_args } from "$/__tests__/fixtures/route-args";
import type { TestDb } from "$/pg/test-utils/pglite";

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
const np = vi.hoisted(() => ({ currencies: vi.fn() }));
vi.mock("$/kit/nowpayments", () => ({ np }));

const fuse = vi.hoisted(() => ({ fails: false }));
vi.mock("fuse.js", async (actual) => {
  const Real = (await actual<typeof import("fuse.js")>()).default;
  return {
    default: class extends Real<unknown> {
      override search(
        ...args: Parameters<InstanceType<typeof Real>["search"]>
      ) {
        if (fuse.fails) throw new Error("index broke");
        return super.search(...args);
      }
    },
  };
});
const reported = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error: reported }));

const { loader } = await import("./api.tokens._index");
const { create_test_db } = await import("$/pg/test-utils/pglite");
const { config } = await import("$/pg/schema/country");
const { refresh_open_coins } = await import("$/open-coins");

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

const list = (qs = "") =>
  loader(doc_args(new Request(`https://x/api/tokens${qs}`)) as any);

describe("GET /api/tokens", () => {
  test("answers the first ten tokens when no query is sent, cached for ten minutes", async () => {
    const res = await list();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe(
      "public, max-age=600, s-maxage=600"
    );
    const body = await res.json();
    expect(body).toHaveLength(10);
    expect(body[0]).toMatchObject({
      id: "1",
      code: "BTC",
      name: "Bitcoin",
      network: "btc",
    });
  });

  test("answers a query with the best matches first", async () => {
    const res = await list("?q=dogecoin");

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(
      "public, max-age=600, s-maxage=600"
    );
    const body = await res.json();
    expect(body.length).toBeLessThanOrEqual(10);
    expect(body[0]).toMatchObject({ code: "DOGE", name: "Dogecoin" });
  });

  test("leaves out a coin nowpayments has switched off, searched for or not", async () => {
    np.currencies.mockResolvedValueOnce(["eth", "ltc"]);
    await refresh_open_coins(test_db.current!.db as any);
    try {
      const first: IToken[] = await (await list()).json();
      const searched: IToken[] = await (await list("?q=eth")).json();

      // custom tokens always stay, and they sit past the first ten: coins
      // that are off don't use up the ten answered
      expect(first.map((x) => x.code)).toEqual([
        "ETH",
        "LTC",
        "KARATE-1",
        "KARATE-295",
        "REEF-1",
        "REEF-56",
        "REEF-13939",
      ]);
      expect(searched.map((x) => x.code)).toEqual([
        "ETH",
        "KARATE-1",
        "REEF-1",
      ]);
    } finally {
      await test_db.current!.db.delete(config);
    }
  });

  test("answers a thrown search with a reported internal_error json error", async () => {
    fuse.fails = true;
    try {
      const res = await list("?q=dogecoin");

      expect(res.status).toBe(500);
      expect(res.headers.get("content-type")).toBe("application/json");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({
        error: {
          code: "internal_error",
          message:
            "Better Giving hit an error and could not complete this request.",
        },
      });
      expect(reported).toHaveBeenCalledOnce();
    } finally {
      fuse.fails = false;
    }
  });
});

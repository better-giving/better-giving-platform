import { is_custom, tokens_list } from "@better-giving/crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

const np = vi.hoisted(() => ({ currencies: vi.fn() }));
vi.mock("./kit/nowpayments", () => ({ np }));

const { open_coins, refresh_open_coins } = await import("./open-coins");
const { create_test_db } = await import("./pg/test-utils/pglite");
const { config } = await import("./pg/schema/country");

type Db = Parameters<typeof open_coins>[0];
let t: Awaited<ReturnType<typeof create_test_db>>;
// pglite's drizzle handle differs from neon's only in the result-type HKT
const db = () => t.db as unknown as Db;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  np.currencies.mockReset();
  await t.db.delete(config);
});

const open_codes = async () =>
  tokens_list.filter(await open_coins(db())).map((x) => x.code);
const custom_codes = tokens_list
  .filter((x) => is_custom(x.id))
  .map((x) => x.code);

describe("open coins", () => {
  test("every coin is open until a list is saved", async () => {
    np.currencies.mockRejectedValueOnce(new Error("nowpayments is down"));

    await expect(refresh_open_coins(db())).rejects.toThrow("down");

    expect(await open_codes()).toEqual(tokens_list.map((x) => x.code));
  });

  test("only the coins on the newest list are open, and the custom ones", async () => {
    np.currencies.mockResolvedValueOnce(["btc", "doge"]);
    await refresh_open_coins(db());
    np.currencies.mockResolvedValueOnce(["eth", "btc"]);
    await refresh_open_coins(db());

    expect(custom_codes.length).toBeGreaterThan(0);
    expect((await open_codes()).sort()).toEqual(
      ["BTC", "ETH", ...custom_codes].sort()
    );
  });

  test("a failed read, an empty list and one with none of our coins keep the last good list", async () => {
    np.currencies.mockResolvedValueOnce(["btc"]);
    await refresh_open_coins(db());
    const good = await open_codes();

    np.currencies
      .mockRejectedValueOnce(new Error("nowpayments is down"))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(["not-one-of-ours"]);
    for (let i = 0; i < 3; i++) {
      await expect(refresh_open_coins(db())).rejects.toThrow();
      expect(await open_codes()).toEqual(good);
    }
  });
});

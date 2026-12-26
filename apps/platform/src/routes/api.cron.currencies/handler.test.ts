import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { currency_rates_get } from "$/pg/queries/country";
import { config, currency_rates } from "$/pg/schema/country";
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
const retrieve = vi.hoisted(() => vi.fn());
vi.mock("$/kit/stripe", () => ({ stripe: { countrySpecs: { retrieve } } }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { gift_currencies } = await import("$/partner/currencies");
const { index } = await import("./handler");

const db = () => test_db.current!.db;
const offered = () => gift_currencies(db() as never);

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  report_error.mockReset();
  await db().delete(config);
  await db().delete(currency_rates);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ rates: { USD: 1, EUR: 0.93423, SLL: 20_000, SLE: 23 } })
  );
  return () => vi.restoreAllMocks();
});

test("saves the rates, and the currencies stripe takes from a us account", async () => {
  retrieve.mockResolvedValue({
    supported_payment_currencies: ["usd", "sle", "eur", "xyz"],
  });

  await index();

  expect(retrieve).toHaveBeenCalledWith("US");
  expect(await offered()).toEqual([
    { code: "USD", upusd: 1 },
    { code: "EUR", upusd: 0.93423 },
    { code: "SLE", upusd: 23 },
  ]);
});

test("a stripe failure is reported: the rates are saved, and the saved list stays", async () => {
  retrieve.mockResolvedValueOnce({
    supported_payment_currencies: ["usd", "eur"],
  });
  await index();
  await db().delete(currency_rates);
  retrieve.mockRejectedValueOnce(new Error("stripe is down"));

  await expect(index()).resolves.toEqual({ statusCode: 200 });

  expect(report_error).toHaveBeenCalledOnce();
  expect((await currency_rates_get("USD"))!.rates).toEqual({
    USD: 1,
    EUR: 0.93423,
    SLE: 23,
  });
  expect((await offered()).map((c) => c.code)).toEqual(["USD", "EUR"]);
});

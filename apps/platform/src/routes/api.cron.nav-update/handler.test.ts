import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { ITicker } from "@/nav";
import { nav_holders, nav_log_positions, nav_logs } from "$/pg/schema/nav";
import { create_test_db, type TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const update_tickers_mock = vi.hoisted(() => vi.fn());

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
vi.mock("./update-tickers", () => ({
  update_tickers: update_tickers_mock,
}));

import { nav_log_append, nav_ltd } from "$/pg/queries/nav";
import { index } from "./handler";

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  update_tickers_mock.mockReset();
  await db().delete(nav_holders);
  await db().delete(nav_log_positions);
  await db().delete(nav_logs);
});

describe("daily nav update locking", () => {
  test("locks before its transactional read and keeps units appended while quotes were fetched", async () => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    // 500 CASH ($1) + 5 IVV ($100) = $1000 across 100 units ($10/unit)
    await db().transaction(async (tx) => {
      await tx.insert(nav_logs).values({
        date: yesterday,
        reason: "seed",
        units: 100,
        price: 10,
        price_updated: yesterday,
      });
      await tx.insert(nav_log_positions).values([
        {
          date: yesterday,
          ticker: "CASH",
          qty: 500,
          price: 1,
          value: 500,
          price_date: yesterday,
        },
        {
          date: yesterday,
          ticker: "IVV",
          qty: 5,
          price: 100,
          value: 500,
          price_date: yesterday,
        },
      ]);
      await tx.insert(nav_holders).values({
        date: yesterday,
        npo_id: 1,
        units: 100,
      });
    });

    const quote_date = new Date().toISOString();
    update_tickers_mock.mockImplementation(async (tickers: ITicker[]) => {
      // Simulate an overlapping web request appending units while Finnhub/CoinGecko quotes run.
      await nav_log_append(db() as any, {
        reason: "in-flight-settlement",
        date: quote_date,
        cash_delta: 200,
        holder_deltas: [{ npo_id: 2, units_delta: 20 }],
      });
      return tickers.map((t) =>
        t.id === "IVV"
          ? { ...t, price: 120, value: t.qty * 120, price_date: quote_date }
          : { ...t, price_date: quote_date }
      );
    });

    const tx_steps: string[][] = [];
    const client = test_db.current!.client;
    const orig = client.transaction.bind(client);
    const spy = vi.spyOn(client, "transaction").mockImplementation((work) =>
      orig((tx) => {
        const steps: string[] = [];
        tx_steps.push(steps);
        const query = tx.query.bind(tx);
        tx.query = ((text: string, params?: any[], options?: any) => {
          if (/pg_advisory_xact_lock\(/.test(text)) {
            steps.push(`lock:${params?.[0]}`);
          } else if (/^select\b.*from "nav_logs"/i.test(text)) {
            steps.push("select_nav_logs");
          } else if (/^insert into "nav_logs"/i.test(text)) {
            steps.push("insert_nav_logs");
          }
          return query(text, params, options);
        }) as typeof tx.query;
        return work(tx);
      })
    );

    let res: { statusCode: number };
    try {
      res = await index();
    } finally {
      spy.mockRestore();
    }

    expect(res.statusCode).toBe(200);
    // First tx is the in-flight nav_log_append; second tx is nav-update's locked read + put.
    expect(tx_steps).toEqual([
      ["lock:nav_logs", "select_nav_logs", "insert_nav_logs"],
      ["lock:nav_logs", "select_nav_logs", "lock:nav_logs", "insert_nav_logs"],
    ]);

    const head = await nav_ltd(db() as any);
    // 700 CASH ($1) + 5 IVV ($120) = $1300 across 120 units (both NPOs preserved)
    expect(head.units).toBe(120);
    expect(head.holders).toEqual({ 1: 100, 2: 20 });
    expect(head.composition.CASH.qty).toBe(700);
    expect(head.composition.IVV.price).toBe(120);
    expect(head.composition.IVV.value).toBe(600);
    expect(head.value).toBe(1300);
    expect(head.price).toBeCloseTo(1300 / 120, 10);
  });
});

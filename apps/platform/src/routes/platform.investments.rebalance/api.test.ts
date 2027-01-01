import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { rebalance_log_txs, rebalance_logs } from "$/pg/schema/liquid";
import { nav_holders, nav_log_positions, nav_logs } from "$/pg/schema/nav";
import { create_test_db, type TestDb } from "$/pg/test-utils/pglite";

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
vi.mock("#/.server/toast", () => ({
  dataWithError: vi.fn((_d: unknown, msg: string, init?: ResponseInit) =>
    init ? { error: msg, status: init.status } : { error: msg }
  ),
}));

import { nav_ltd } from "$/pg/queries/nav";
import { action } from "./api";

const db = () => test_db.current!.db;
const NOW = "2026-12-01T12:00:00.000Z";

/** spends 20 CASH on IVV */
const TXS = [
  {
    tx_id: "t1",
    in_id: "IVV",
    out_id: "CASH",
    in_qty: "2",
    out_qty: "20",
    price: "10",
    fee: "",
  },
];

async function seed_nav(opts: { units: number; cash: number; date?: string }) {
  const date = opts.date ?? "2026-12-01T00:00:00.000Z";
  await db().transaction(async (tx) => {
    await tx.insert(nav_logs).values({
      date,
      reason: "seed",
      units: opts.units,
      price: 1,
      price_updated: date,
    });
    await tx.insert(nav_log_positions).values([
      {
        date,
        ticker: "CASH",
        qty: opts.cash,
        price: 1,
        value: opts.cash,
        price_date: date,
      },
      {
        date,
        ticker: "IVV",
        qty: 0,
        price: 10,
        value: 0,
        price_date: date,
      },
    ]);
    if (opts.units > 0) {
      await tx.insert(nav_holders).values({
        date,
        npo_id: 1,
        units: opts.units,
      });
    }
  });
}

const call = (body: unknown) =>
  (action as any)({
    request: new Request("http://x/platform/investments/rebalance", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  });

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  await db().delete(rebalance_log_txs);
  await db().delete(rebalance_logs);
  await db().delete(nav_holders);
  await db().delete(nav_log_positions);
  await db().delete(nav_logs);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("rebalance", () => {
  it("a review made against balances that have since dropped answers in place and writes nothing", async () => {
    // the page reviewed 100 CASH; only 10 is left
    await seed_nav({ units: 10, cash: 10 });

    const res = await call(TXS);

    expect(res).toEqual({ error: "A ticker's balance would go negative" });
    expect(await db().select().from(rebalance_logs)).toHaveLength(0);
    expect(await db().select().from(nav_logs)).toHaveLength(1);
  });

  it("a portfolio with no units is refused with a 4xx and writes nothing", async () => {
    await seed_nav({ units: 0, cash: 100 });

    const res = await call(TXS);

    expect(res).toEqual({
      error: "Can't rebalance: the portfolio has no units yet.",
      status: 400,
    });
    expect(await db().select().from(rebalance_logs)).toHaveLength(0);
    expect(await db().select().from(nav_logs)).toHaveLength(1);
  });

  it("a malformed tx list is refused with 400", async () => {
    await seed_nav({ units: 100, cash: 100 });

    const thrown = await call([]).then(
      () => undefined,
      (e: unknown) => e
    );

    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).status).toBe(400);
    expect(await db().select().from(rebalance_logs)).toHaveLength(0);
    expect(await db().select().from(nav_logs)).toHaveLength(1);
  });

  it("locks nav_logs before reading nav_ltd, writes rebalance + nav snapshot, and advances past a same-ms head", async () => {
    // Seed head at the exact current timestamp to verify next_nav_date avoids 23505 collision.
    await seed_nav({ units: 100, cash: 100, date: NOW });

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

    let res: unknown;
    try {
      res = await call(TXS);
    } finally {
      spy.mockRestore();
    }

    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(302);
    expect(tx_steps).toEqual([
      ["lock:nav_logs", "select_nav_logs", "lock:nav_logs", "insert_nav_logs"],
    ]);

    const head = await nav_ltd(db() as any);
    expect(head.date).toBe("2026-12-01T12:00:00.001Z");
    expect(head.units).toBe(100);
    expect(head.holders).toEqual({ 1: 100 });
    expect(head.composition.CASH.qty).toBe(80);
    expect(head.composition.IVV.qty).toBe(2);
    expect(head.composition.IVV.value).toBe(20);
    expect(head.value).toBe(100);
    expect(head.price).toBe(1);

    const rebs = await db().select().from(rebalance_logs);
    expect(rebs).toHaveLength(1);
    expect(rebs[0]!.date).toBe("2026-12-01T12:00:00.001Z");
    expect(await db().select().from(rebalance_log_txs)).toHaveLength(1);
  });
});

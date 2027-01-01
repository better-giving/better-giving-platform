import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { nav_holders, nav_log_positions, nav_logs } from "../schema/nav";
import { create_test_db, type TestDb } from "../test-utils/pglite";
import type { DbOrTx } from "./helpers";
import { nav_log_append, nav_log_put, nav_ltd } from "./nav";

// pglite's drizzle handle differs from neon's only in the result-type HKT
const as_db = (x: unknown) => x as DbOrTx;

let test_db: TestDb;

beforeAll(async () => {
  test_db = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db?.client.close();
});

beforeEach(async () => {
  await test_db.db.delete(nav_holders);
  await test_db.db.delete(nav_log_positions);
  await test_db.db.delete(nav_logs);
});

const SEED_DATE = "2026-12-01T00:00:00.000Z";

async function seed_nav(opts?: {
  cash?: number;
  units?: number;
  price?: number;
}) {
  const cash = opts?.cash ?? 1000;
  const units = opts?.units ?? 100;
  const price = opts?.price ?? 10;
  await test_db.db.transaction(async (tx) => {
    await tx.insert(nav_logs).values({
      date: SEED_DATE,
      reason: "seed",
      units,
      price,
      price_updated: SEED_DATE,
    });
    await tx.insert(nav_log_positions).values({
      date: SEED_DATE,
      ticker: "CASH",
      qty: cash,
      price: 1,
      value: cash,
      price_date: SEED_DATE,
    });
    await tx.insert(nav_holders).values({
      date: SEED_DATE,
      npo_id: 1,
      units,
    });
  });
}

/** records advisory lock, nav_logs select, and nav_logs insert order per transaction */
function trace_nav_txs() {
  const txs: string[][] = [];
  const client = test_db.client;
  const orig = client.transaction.bind(client);
  const spy = vi.spyOn(client, "transaction").mockImplementation((work) =>
    orig((tx) => {
      const steps: string[] = [];
      txs.push(steps);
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
  return { txs, restore: () => spy.mockRestore() };
}

describe("nav ledger transaction locking", () => {
  test("two overlapping nav_log_append writers lock before reading and keep both changes", async () => {
    await seed_nav({ cash: 1000, units: 100, price: 10 });
    const trace = trace_nav_txs();

    try {
      // Writer B carries an earlier timestamp than Writer A to prove the second
      // writer advances past the committed head instead of colliding or sorting behind it.
      await Promise.all([
        nav_log_append(as_db(test_db.db), {
          reason: "writer-a",
          date: "2026-12-01T00:00:01.005Z",
          cash_delta: 200,
          holder_deltas: [{ npo_id: 2, units_delta: 20 }],
        }),
        nav_log_append(as_db(test_db.db), {
          reason: "writer-b",
          date: "2026-12-01T00:00:01.001Z",
          cash_delta: 150,
          holder_deltas: [{ npo_id: 3, units_delta: 15 }],
        }),
      ]);
    } finally {
      trace.restore();
    }

    expect(trace.txs).toEqual([
      ["lock:nav_logs", "select_nav_logs", "insert_nav_logs"],
      ["lock:nav_logs", "select_nav_logs", "insert_nav_logs"],
    ]);

    const head = await nav_ltd(as_db(test_db.db));
    expect(head.units).toBe(135);
    expect(head.price).toBe(10);
    expect(head.composition.CASH.qty).toBe(1350);
    expect(head.composition.CASH.value).toBe(1350);
    expect(head.holders).toEqual({ 1: 100, 2: 20, 3: 15 });
    expect(Date.parse(head.date)).toBeGreaterThan(
      Date.parse("2026-12-01T00:00:01.005Z")
    );
  });

  test("two overlapping writers targeting the same npo at the exact same timestamp lock before reading and keep both deltas", async () => {
    await seed_nav({ cash: 1000, units: 100, price: 10 });
    const same_ts = "2026-12-01T00:00:02.000Z";
    const trace = trace_nav_txs();

    try {
      await Promise.all([
        nav_log_append(as_db(test_db.db), {
          reason: "settlement",
          date: same_ts,
          cash_delta: 300,
          holder_deltas: [{ npo_id: 1, units_delta: 30 }],
        }),
        nav_log_append(as_db(test_db.db), {
          reason: "refund",
          date: same_ts,
          cash_delta: -50,
          holder_deltas: [{ npo_id: 1, units_delta: -5 }],
        }),
      ]);
    } finally {
      trace.restore();
    }

    expect(trace.txs).toEqual([
      ["lock:nav_logs", "select_nav_logs", "insert_nav_logs"],
      ["lock:nav_logs", "select_nav_logs", "insert_nav_logs"],
    ]);

    const head = await nav_ltd(as_db(test_db.db));
    expect(head.units).toBe(125);
    expect(head.composition.CASH.qty).toBe(1250);
    expect(head.holders).toEqual({ 1: 125 });
  });

  test("nav_log_put takes the same nav_logs advisory lock before writing", async () => {
    await seed_nav({ cash: 1000, units: 100, price: 10 });
    const current = await nav_ltd(as_db(test_db.db));
    const trace = trace_nav_txs();

    try {
      await nav_log_put(as_db(test_db.db), {
        ...current,
        date: "2026-12-02T00:00:00.000Z",
        reason: "full-put",
      });
    } finally {
      trace.restore();
    }

    expect(trace.txs).toEqual([["lock:nav_logs", "insert_nav_logs"]]);
  });
});

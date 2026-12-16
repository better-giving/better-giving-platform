import { sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { queue_dedupe } from "../schema/queue-dedupe";
import { create_test_db, type TestDb } from "../test-utils/pglite";
import type { DbOrTx } from "./helpers";
import {
  queue_dedupe_claim,
  queue_send_once,
  queue_dedupe_sweep,
} from "./queue-dedupe";

const as_db = (x: unknown) => x as DbOrTx;
const WINDOW_MS = 10 * 60 * 1000;

let test_db: TestDb;

beforeAll(async () => {
  test_db = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db?.client.close();
});

beforeEach(async () => {
  await test_db.db.delete(queue_dedupe);
});

/** back-dates a claim, as the window passing would */
const age = (key: string, ms: number) =>
  test_db.db.execute(
    sql`update queue_dedupe set claimed_at = now() - ${ms} * interval '1 millisecond' where key = ${key}`
  );

describe("queue_dedupe_claim", () => {
  test("the first claim of a key wins and a repeat inside the window loses", async () => {
    const db = as_db(test_db.db);

    expect(await queue_dedupe_claim("k", WINDOW_MS, db)).toBe(true);
    expect(await queue_dedupe_claim("k", WINDOW_MS, db)).toBe(false);
    expect(await queue_dedupe_claim("other", WINDOW_MS, db)).toBe(true);
  });

  test("a claim past the window is taken again in place", async () => {
    const db = as_db(test_db.db);
    await queue_dedupe_claim("k", WINDOW_MS, db);

    await age("k", WINDOW_MS + 1000);
    expect(await queue_dedupe_claim("k", WINDOW_MS, db)).toBe(true);
    // the re-claim restarted the window
    expect(await queue_dedupe_claim("k", WINDOW_MS, db)).toBe(false);
  });

  test("concurrent claims of one key yield exactly one winner", async () => {
    const db = as_db(test_db.db);

    const won = await Promise.all(
      Array.from({ length: 5 }, () => queue_dedupe_claim("k", WINDOW_MS, db))
    );

    expect(won.filter(Boolean)).toHaveLength(1);
  });
});

describe("queue_send_once", () => {
  test("a failed send rolls back even when the database refuses cleanup", async () => {
    const db = as_db(test_db.db);
    await test_db.db
      .execute(sql`create function refuse_cleanup() returns trigger language plpgsql as $$
      begin raise exception 'cleanup unavailable'; end $$`);
    await test_db.db
      .execute(sql`create trigger refuse_cleanup before delete on queue_dedupe
      for each statement execute function refuse_cleanup()`);
    try {
      const send = vi
        .fn()
        .mockRejectedValueOnce(new Error("queue down"))
        .mockResolvedValue(undefined);
      await expect(queue_send_once("k", WINDOW_MS, send, db)).rejects.toThrow(
        "queue down"
      );
      expect(await test_db.db.select().from(queue_dedupe)).toHaveLength(0);
      expect(await queue_send_once("k", WINDOW_MS, send, db)).toBe(true);
      expect(await queue_send_once("k", WINDOW_MS, send, db)).toBe(false);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      await test_db.db.execute(sql`drop function refuse_cleanup() cascade`);
    }
  });

  test("a waiting producer sends when the first attempt rolls back", async () => {
    const db = as_db(test_db.db);
    const results = await Promise.allSettled([
      queue_send_once(
        "k",
        WINDOW_MS,
        async () => {
          throw new Error("rejected");
        },
        db
      ),
      queue_send_once("k", WINDOW_MS, async () => {}, db),
    ]);
    expect(results).toMatchObject([
      { status: "rejected" },
      { status: "fulfilled", value: true },
    ]);
  });
});

describe("queue_dedupe_sweep", () => {
  test("deletes claims stamped before the cutoff and keeps the rest", async () => {
    const db = as_db(test_db.db);
    await queue_dedupe_claim("old", WINDOW_MS, db);
    await queue_dedupe_claim("new", WINDOW_MS, db);
    await age("old", 2 * 24 * 60 * 60 * 1000);

    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    expect(await queue_dedupe_sweep(cutoff, db)).toBe(1);

    const left = await test_db.db.select().from(queue_dedupe);
    expect(left.map((r) => r.key)).toEqual(["new"]);
  });

  test("takes at most one batch", async () => {
    const db = as_db(test_db.db);
    for (const key of ["a", "b", "c"]) {
      await queue_dedupe_claim(key, WINDOW_MS, db);
    }

    const future = new Date(Date.now() + 1000).toISOString();
    expect(await queue_dedupe_sweep(future, db, 2)).toBe(2);
    expect(await test_db.db.select().from(queue_dedupe)).toHaveLength(1);
  });
});

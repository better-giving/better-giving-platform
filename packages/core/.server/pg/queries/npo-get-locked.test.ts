import { eq, inArray, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { npos } from "../schema/npo";
import { create_test_db, type TestDb } from "../test-utils/pglite";
import type { DbOrTx, Tx } from "./helpers";
import { npo_get_locked, npo_lock_many } from "./npo";

// pglite's drizzle handle differs from neon's only in the result-type HKT,
// which this query does not read.
const as_db = (x: unknown) => x as DbOrTx;
const as_tx = (x: unknown) => x as Tx;

let test_db: TestDb;
let npo_id: number;

beforeAll(async () => {
  test_db = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db?.client.close();
});

beforeEach(async () => {
  const db = test_db.db;
  await db.delete(npos);
  const [npo] = await db
    .insert(npos)
    .values({
      registration_number: "EIN-LOCKED",
      name: "Locked Read NPO",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      liq: 250.5,
      lock_units: 7.25,
    })
    .returning();
  npo_id = npo!.id;
});

describe("npo_get_locked", () => {
  test("reads the npo's balances inside a transaction", async () => {
    const npo = await test_db.db.transaction((tx) =>
      npo_get_locked(as_db(tx), npo_id)
    );

    expect(npo).toMatchObject({ id: npo_id, liq: 250.5, lock_units: 7.25 });
  });

  test("is undefined for an npo that does not exist", async () => {
    const npo = await test_db.db.transaction((tx) =>
      npo_get_locked(as_db(tx), npo_id + 1)
    );

    expect(npo).toBeUndefined();
  });

  // a row lock stamps the locker's xid into xmax; a plain read leaves it 0
  test("holds the npo row locked by the calling transaction", async () => {
    const [row] = await test_db.db.transaction(async (tx) => {
      await npo_get_locked(as_db(tx), npo_id);
      return tx
        .select({
          xmax: sql<string>`xmax::text`,
          xid: sql<string>`pg_current_xact_id()::text`,
        })
        .from(npos)
        .where(eq(npos.id, npo_id));
    });

    expect(row!.xmax).toBe(row!.xid);
  });
});

describe("npo_lock_many", () => {
  test("locks distinct npo rows in ascending id order with FOR NO KEY UPDATE", async () => {
    const [second] = await test_db.db
      .insert(npos)
      .values({
        registration_number: "EIN-LOCKED-2",
        name: "Locked Read NPO 2",
        endow_designation: "Charity",
        overview_pt: "[]",
        hq_country: "United States",
      })
      .returning();
    const other_id = second!.id;
    const lock_queries: { text: string; params?: unknown[] }[] = [];

    const orig = test_db.client.transaction.bind(test_db.client);
    const spy = vi
      .spyOn(test_db.client, "transaction")
      .mockImplementation((work) =>
        orig((tx) => {
          const query = tx.query.bind(tx);
          tx.query = ((text: string, params?: any[], options?: any) => {
            if (/from "npos".*for no key update/i.test(text)) {
              lock_queries.push({ text, params });
            }
            return query(text, params, options);
          }) as typeof tx.query;
          return work(tx);
        })
      );

    let rows: { id: number; xmax: string; xid: string }[];
    try {
      rows = await test_db.db.transaction(async (tx) => {
        // pass reverse + duplicate ids to verify dedup and ascending lock order
        await npo_lock_many(as_tx(tx), [other_id, npo_id, other_id]);
        return tx
          .select({
            id: npos.id,
            xmax: sql<string>`xmax::text`,
            xid: sql<string>`pg_current_xact_id()::text`,
          })
          .from(npos)
          .where(inArray(npos.id, [npo_id, other_id]));
      });
    } finally {
      spy.mockRestore();
    }

    expect(lock_queries).toHaveLength(1);
    expect(lock_queries[0]!.text).toMatch(
      /order by "npos"\."id" asc for no key update/i
    );
    expect(lock_queries[0]!.params).toEqual([npo_id, other_id]);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.xmax).toBe(r.xid);
  });
});

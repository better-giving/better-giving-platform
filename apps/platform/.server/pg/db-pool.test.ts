import { describe, expect, test } from "vitest";
import { db, with_db_scope } from "./db-pool";

// a pool connects on its first query, so none of this touches a database
describe("db outside a request, on node", () => {
  test("a script gets one pool of its own and a fresh one after it ends", async () => {
    const first = db.$client;
    expect(db.$client).toBe(first);
    await first.end();
    expect(db.$client).not.toBe(first);
    await db.$client.end();
  });

  test("inside a scope it uses the scope's pool, not the script's", async () => {
    const script_pool = db.$client;
    const ctx = { waitUntil: () => {} };
    const scoped = await with_db_scope(ctx, async () => db.$client);
    expect(scoped).not.toBe(script_pool);
    await script_pool.end();
  });
});

import { Pool as NeonPool } from "@neondatabase/serverless";
import { Pool as PgPool } from "pg";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const bindings = vi.hoisted(() => ({
  current: undefined as
    | { HYPERDRIVE?: { connectionString: string } }
    | undefined,
}));
vi.mock("../cloudflare", () => ({ worker_bindings: () => bindings.current }));

import { db, with_db_scope } from "./db-pool";

// a pool connects on its first query, so none of this touches a database;
// `end` is stubbed on the prototypes so a close is observable
// (the project restores spies after every test, so they are made in each)
let pg_end: ReturnType<typeof vi.spyOn>;
let neon_end: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  pg_end = vi.spyOn(PgPool.prototype, "end").mockResolvedValue();
  neon_end = vi.spyOn(NeonPool.prototype, "end").mockResolvedValue();
});

const HYPERDRIVE_URL = "postgres://u:p@hyperdrive.invalid:5432/app";

afterEach(() => {
  bindings.current = undefined;
  vi.unstubAllGlobals();
});

const on_workerd = () =>
  vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });

const scope = () => {
  const waited: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waited.push(p) };
  return { ctx, waited };
};

describe("a request's db on workerd", () => {
  beforeEach(on_workerd);

  test("it is a node-postgres pool on the HYPERDRIVE binding's connection string", async () => {
    bindings.current = { HYPERDRIVE: { connectionString: HYPERDRIVE_URL } };
    const { ctx } = scope();
    const client = await with_db_scope(ctx, async () => db.$client);
    expect(client).toBeInstanceOf(PgPool);
    expect((client as PgPool).options.connectionString).toBe(HYPERDRIVE_URL);
    // workerd allows 6 open connections per request
    expect((client as PgPool).options.max).toBe(5);
  });

  // an absent binding and an empty connection string are one falsy check
  test("a missing HYPERDRIVE binding, or an empty connection string, is an error, not a fallback to DATABASE_URL", async () => {
    for (const current of [{}, { HYPERDRIVE: { connectionString: "" } }]) {
      bindings.current = current;
      const { ctx } = scope();
      await expect(with_db_scope(ctx, async () => 1)).rejects.toThrow(
        /HYPERDRIVE.*must declare/
      );
    }
    expect(neon_end).not.toHaveBeenCalled();
  });

  // when the scope closes is db-scope.test.ts's; this is which pool it closes
  test("the request's pg pool is ended, and neon's is not", async () => {
    bindings.current = { HYPERDRIVE: { connectionString: HYPERDRIVE_URL } };
    const { ctx, waited } = scope();
    await with_db_scope(ctx, async () => db.$client);
    await Promise.all(waited);
    expect(pg_end).toHaveBeenCalledTimes(1);
    expect(neon_end).not.toHaveBeenCalled();
  });

  // workerd hangs a request that reuses another request's socket, so a pool
  // shared across requests would pass every test above and hang the live
  // worker. the second request starts while the first is still open, and the
  // first reads its pool again after the second has run: one "current db"
  // variable would hand it the second request's pool, where per-request
  // storage keeps it on its own
  test("each request gets a pool of its own: two requests, two pools, each ended", async () => {
    bindings.current = { HYPERDRIVE: { connectionString: HYPERDRIVE_URL } };
    const { ctx, waited } = scope();
    let open_first!: () => void;
    const gate = new Promise<void>((resolve) => {
      open_first = resolve;
    });
    const first = with_db_scope(ctx, async () => {
      const before = db.$client;
      await gate;
      return { before, after: db.$client };
    });
    const second_pool = await with_db_scope(ctx, async () => db.$client);
    open_first();
    const { before: first_pool, after: first_pool_again } = await first;
    await Promise.all(waited);
    expect(first_pool_again).toBe(first_pool);
    expect(first_pool).toBeInstanceOf(PgPool);
    expect(second_pool).toBeInstanceOf(PgPool);
    expect(first_pool).not.toBe(second_pool);
    expect(pg_end).toHaveBeenCalledTimes(2);
    expect(new Set(pg_end.mock.contexts)).toEqual(
      new Set([first_pool, second_pool])
    );
  });

  // a transaction takes one connection from the pool and holds it to the end
  test("a transaction runs on one pooled connection and releases it", async () => {
    bindings.current = { HYPERDRIVE: { connectionString: HYPERDRIVE_URL } };
    const query = vi.fn(async () => ({ rows: [], fields: [], rowCount: 0 }));
    const release = vi.fn();
    const connect = vi
      .spyOn(PgPool.prototype, "connect")
      .mockResolvedValue({ query, release } as never);
    await with_db_scope({ waitUntil: () => {} }, () =>
      db.transaction(async () => {})
    );
    expect(connect).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

// no worker at all: a node script, a job or a test reads DATABASE_URL
describe("a db with no worker", () => {
  test("a scope opens neon's websocket pool and ends it, whatever bindings say", async () => {
    bindings.current = { HYPERDRIVE: { connectionString: HYPERDRIVE_URL } };
    const { ctx, waited } = scope();
    const client = await with_db_scope(ctx, async () => db.$client);
    expect(client).toBeInstanceOf(NeonPool);
    // workerd allows 6 open connections per request, and neon's default is 10
    expect(
      (client as NeonPool & { options: { max?: number } }).options.max
    ).toBe(5);
    await Promise.all(waited);
    expect(neon_end).toHaveBeenCalledTimes(1);
    expect(pg_end).not.toHaveBeenCalled();
  });
});

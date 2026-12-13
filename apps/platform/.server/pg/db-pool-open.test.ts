import { Pool as NeonPool } from "@neondatabase/serverless";
import { Pool as PgPool } from "pg";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const bindings = vi.hoisted(() => ({
  current: undefined as
    | { HYPERDRIVE?: { connectionString: string } }
    | undefined,
}));
vi.mock("../cloudflare", () => ({ worker_bindings: () => bindings.current }));

import { with_db_scope, db } from "./db-pool";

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
});

const run = async () => {
  const waited: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waited.push(p) };
  const client = await with_db_scope(ctx, async () => db.$client);
  return { client, waited };
};

describe("a request's db", () => {
  test("with a HYPERDRIVE binding it opens a node-postgres pool on the binding's connection string", async () => {
    bindings.current = { HYPERDRIVE: { connectionString: HYPERDRIVE_URL } };
    const { client } = await run();
    expect(client).toBeInstanceOf(PgPool);
    expect((client as PgPool).options.connectionString).toBe(HYPERDRIVE_URL);
    // workerd allows 6 open connections per request
    expect((client as PgPool).options.max).toBe(5);
  });

  test("without one it opens neon's websocket pool", async () => {
    bindings.current = {};
    const { client } = await run();
    expect(client).toBeInstanceOf(NeonPool);
    expect(client).not.toBeInstanceOf(PgPool);
  });

  test("a binding without a connection string falls back to neon's pool", async () => {
    bindings.current = { HYPERDRIVE: { connectionString: "" } };
    const { client } = await run();
    expect(client).toBeInstanceOf(NeonPool);
  });

  test("outside workerd, where there are no bindings, it is neon's pool too", async () => {
    bindings.current = undefined;
    const { client } = await run();
    expect(client).toBeInstanceOf(NeonPool);
  });

  test("the hyperdrive pool is ended once the request settles", async () => {
    bindings.current = { HYPERDRIVE: { connectionString: HYPERDRIVE_URL } };
    const { waited } = await run();
    await Promise.all(waited);
    expect(pg_end).toHaveBeenCalledTimes(1);
    expect(neon_end).not.toHaveBeenCalled();
  });

  test("the neon pool is ended once the request settles", async () => {
    bindings.current = {};
    const { waited } = await run();
    await Promise.all(waited);
    expect(neon_end).toHaveBeenCalledTimes(1);
    expect(pg_end).not.toHaveBeenCalled();
  });

  test("the hyperdrive pool is ended when the request throws", async () => {
    bindings.current = { HYPERDRIVE: { connectionString: HYPERDRIVE_URL } };
    const waited: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void waited.push(p) };
    await expect(
      with_db_scope(ctx, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    await Promise.all(waited);
    expect(pg_end).toHaveBeenCalledTimes(1);
  });

  // a transaction takes one connection from the pool and holds it to the end
  test("a transaction on the hyperdrive db runs on one pooled connection and releases it", async () => {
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
    const statements = (query.mock.calls as unknown[][]).map(([q]) =>
      (typeof q === "string" ? q : (q as { text: string }).text).toLowerCase()
    );
    expect(statements).toEqual(["begin", "commit"]);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

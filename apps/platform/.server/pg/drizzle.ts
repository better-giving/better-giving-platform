import { neonConfig, type Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { drizzle as drizzle_pg } from "drizzle-orm/node-postgres";
import type { Pool as PgPool } from "pg";
import * as schema from "./schema";

/**
 * send single-statement queries over http instead of the pooled websocket.
 *
 * a websocket borrowed from the pool can be closed by neon between the borrow
 * and the reply, and the driver rejects every in-flight query on it with
 * "Connection terminated unexpectedly" — which surfaced as intermittent 500s on
 * read paths that have no transaction and nothing to reconnect for. an http
 * query carries no connection to lose.
 *
 * transactions are unaffected: drizzle takes them through `pool.connect()`,
 * which keeps the websocket, so multi-statement atomicity still holds. the
 * driver also falls back to the socket if anything registers a pool listener
 * other than "error" — nothing here does.
 */
neonConfig.poolQueryViaFetch = true;

/** the app's drizzle instance over a pool; one per process on node, one per request on workerd */
export const make_db = (pool: Pool) => drizzle(pool, { schema });
export type Db = ReturnType<typeof make_db>;

/**
 * the same db over a node-postgres pool, for the Hyperdrive path. both drivers
 * answer the one query and `transaction` API, so callers keep the one `Db`
 * type; only the session class underneath differs, and nothing here reads it.
 */
export const make_pg_db = (pool: PgPool) =>
  drizzle_pg(pool, { schema }) as unknown as Db;

// the Hyperdrive side of the connection: a node-postgres pool for one request,
// on the binding's connection string. db-pool.ts loads this file with a
// dynamic import() only when a request has the binding. `pg` reads `Buffer` as
// it loads, which a browser test that reaches db-pool.ts through a route does
// not have, so nothing that file imports at the top may reach `pg`.
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { type Db } from "./drizzle";
import * as schema from "./schema";

export function open_hyperdrive_db(connection_string: string) {
  const pool = new Pool({
    connectionString: connection_string,
    // workerd allows 6 open connections per request
    max: 5,
  });
  pool.on("error", (err: Error) => {
    console.warn("pg pool: idle client error", err);
  });
  // both drivers answer the one query and `transaction` API, so callers keep
  // the one `Db` type; only the session class underneath differs, and nothing
  // here reads it
  const db = drizzle(pool, { schema }) as unknown as Db;
  return { db, close: () => pool.end() };
}

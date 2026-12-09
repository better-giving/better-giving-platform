// the cloudflare (workerd) connection, swapped in for db-pool.ts (WORKERS_SWAPS
// in plugins/workers-swaps.ts): a pool per request, opened by workers/app.ts.
import { Client, type ClientConfig, Pool } from "@neondatabase/serverless";
import { database } from "../env";
import { create_db_scope } from "./db-scope";
import { type Db, make_db } from "./drizzle";

// workerd's own WebSocket, set on each client rather than on the shared
// neonConfig, which every pool in the isolate reads
class WorkerdClient extends Client {
  constructor(config?: string | ClientConfig) {
    super(config);
    this.neonConfig.webSocketConstructor = WebSocket;
  }
}

// neon's Pool assigns its own Client after construction, so the option a
// plain pg Pool takes would be overwritten
class WorkerdPool extends Pool {
  Client = WorkerdClient;
}

export const { db, with_db_scope } = create_db_scope<Db>(() => {
  // workerd allows 6 open connections per request, and neon's default is 10
  const pool = new WorkerdPool({ connectionString: database.url, max: 5 });
  // an idle client whose socket workerd cancelled emits `error`; with no
  // listener the event is thrown, uncaught, into the request that is running
  pool.on("error", (err: Error) => {
    console.warn("pg pool: idle client error", err);
  });
  return { db: make_db(pool), close: () => pool.end() };
});

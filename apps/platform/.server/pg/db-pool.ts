// the connection: a pool per request on workerd, opened by workers/app.ts. a
// node script (a job, a backfill) has no request, so it gets one pool of its
// own instead.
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

const in_workers = () =>
  typeof navigator !== "undefined" &&
  navigator.userAgent === "Cloudflare-Workers";

function open_pool(max?: number) {
  const pool = new WorkerdPool({ connectionString: database.url, max });
  // an idle client whose socket was cancelled emits `error`; with no listener
  // the event is thrown, uncaught, into the work that is running
  pool.on("error", (err: Error) => {
    console.warn("pg pool: idle client error", err);
  });
  return pool;
}

export const { db, with_db_scope } = create_db_scope<Db>(
  () => {
    // workerd allows 6 open connections per request, and neon's default is 10
    const pool = open_pool(5);
    return { db: make_db(pool), close: () => pool.end() };
  },
  // on workerd a db outside a request must throw, so it gets no fallback
  in_workers()
    ? undefined
    : (release) => {
        const pool = open_pool();
        // jobs finish with `await db.$client.end()`; the next read must not
        // hand back that closed pool
        const end = pool.end.bind(pool);
        pool.end = () => {
          release();
          return end();
        };
        return { db: make_db(pool), close: () => pool.end() };
      }
);

// the connection: a pool per request on workerd, opened by workers/app.ts. a
// node script (a job, a backfill) has no request, so it gets one pool of its
// own instead.
import { Client, type ClientConfig, Pool } from "@neondatabase/serverless";
import { Pool as PgPool } from "pg";
import { type IWorkerEnv, worker_bindings } from "../cloudflare";
import { database } from "../env";
import { create_db_scope } from "./db-scope";
import { type Db, make_db, make_pg_db } from "./drizzle";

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

// a request's db. where the worker has a Hyperdrive binding (staging), it goes
// through that with node-postgres, the driver Cloudflare documents for it, on
// the binding's connection string. a pool rather than one client, so a
// transaction holds a connection of its own and concurrent queries don't
// queue behind it. hyperdrive does the pooling to the database; this pool only
// lives for the request. elsewhere it is neon's websocket pool on DATABASE_URL.
// workerd allows 6 open connections per request, and neon's default is 10
export function open_request_db() {
  // the config types only the bindings its current stage declares, and this
  // one is on staging alone
  const hyperdrive = (worker_bindings() as IWorkerEnv | undefined)?.HYPERDRIVE;
  if (hyperdrive) {
    const pool = new PgPool({
      connectionString: hyperdrive.connectionString,
      max: 5,
    });
    pool.on("error", (err: Error) => {
      console.warn("pg pool: idle client error", err);
    });
    return { db: make_pg_db(pool), close: () => pool.end() };
  }
  const pool = open_pool(5);
  return { db: make_db(pool), close: () => pool.end() };
}

export const { db, with_db_scope } = create_db_scope<Db>(
  open_request_db,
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

// the connection: a pool per request on workerd, opened by workers/app.ts. a
// node script (a job, a backfill) has no request or worker, so it gets one
// pool of its own on DATABASE_URL instead.
import { Client, type ClientConfig, Pool } from "@neondatabase/serverless";
import { worker_bindings } from "../cloudflare";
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

// a request's db. on workerd it is node-postgres (the driver Cloudflare
// documents for Hyperdrive) on the HYPERDRIVE binding's connection string, on
// every stage, with no fallback: a worker without the binding, or with an
// empty connection string, fails here rather than reaching the database some
// other way. the pool is per request so a transaction holds a connection of
// its own and concurrent queries don't queue behind it; hyperdrive does the
// pooling to the database.
// with no worker at all (a node script, a job, a test) there is no binding to
// read, so the db is neon's websocket pool on DATABASE_URL.
export async function open_request_db() {
  if (!in_workers()) {
    // workerd allows 6 open connections per request, and neon's default is 10
    const pool = open_pool(5);
    return { db: make_db(pool), close: () => pool.end() };
  }
  const connection_string = worker_bindings()?.HYPERDRIVE?.connectionString;
  if (!connection_string) {
    throw new Error(
      "HYPERDRIVE is not bound or has no connection string: the stage's worker must declare the HYPERDRIVE binding (cloudflare.config.ts)"
    );
  }
  // loaded here and nowhere else: see hyperdrive.ts
  const { open_hyperdrive_db } = await import("./hyperdrive");
  return open_hyperdrive_db(connection_string);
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

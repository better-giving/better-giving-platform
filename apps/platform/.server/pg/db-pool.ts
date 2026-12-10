// the vercel (node) connection: one pool for the process. the cloudflare build
// resolves this module to db-pool.workers.ts instead (WORKERS_SWAPS in
// plugins/workers-swaps.ts).
import { neonConfig, Pool } from "@neondatabase/serverless";
import ws from "ws";
import { database } from "../env";
import type { IWaitUntil } from "./db-scope";
import { type Db, make_db } from "./drizzle";

neonConfig.webSocketConstructor = ws;

const pool = new Pool({ connectionString: database.url });
// an idle client whose socket neon closed emits `error`; with no listener the
// event is thrown, uncaught, and takes the function instance down
pool.on("error", (err: Error) => {
  console.warn("pg pool: idle client error", err);
});

export const db: Db = make_db(pool);

/** the process-wide db already serves any caller, so there is no scope to open */
export const with_db_scope = <T>(
  _ctx: IWaitUntil,
  fn: () => Promise<T>
): Promise<T> => fn();

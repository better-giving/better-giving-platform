// the vercel (node) connection: one pool for the process. the cloudflare build
// resolves this module to db-pool.workers.ts instead (WORKERS_SWAPS in
// vite.config.ts).
import { neonConfig, Pool } from "@neondatabase/serverless";
import ws from "ws";
import { database } from "../env";
import type { IWaitUntil } from "./db-scope";
import { type Db, make_db } from "./drizzle";

neonConfig.webSocketConstructor = ws;

export const db: Db = make_db(new Pool({ connectionString: database.url }));

/** the process-wide db already serves any caller, so there is no scope to open */
export const with_db_scope = <T>(
  _ctx: IWaitUntil,
  fn: () => Promise<T>
): Promise<T> => fn();

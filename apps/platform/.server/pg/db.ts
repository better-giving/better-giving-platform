// the app's db. on vercel one pool serves the process (db-pool.ts); on
// cloudflare each request gets its own, opened by workers/app.ts, and work
// outside a request (a scheduled handler) opens one with with_db_scope.
//
// `$/pg/db-pool` is spelled as an alias on purpose: the cloudflare build swaps
// that exact specifier (WORKERS_SWAPS in vite.config.ts).
export { db, with_db_scope } from "$/pg/db-pool";
export type { Db } from "./drizzle";

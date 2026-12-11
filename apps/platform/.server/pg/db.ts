// the app's db. each request gets its own pool, opened by workers/app.ts, and
// work outside a request (a scheduled handler) opens one with with_db_scope.
export { db, with_db_scope } from "./db-pool";
export type { Db } from "./drizzle";

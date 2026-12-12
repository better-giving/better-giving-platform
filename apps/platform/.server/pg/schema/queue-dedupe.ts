import { index, pgTable, text } from "drizzle-orm/pg-core";
import { timestamptz_now } from "./columns";

/** the at-most-once record for the cloudflare queue transport: one row per
 * dedupe key (`msg().dedupe`), stamped when a send claimed it. cloudflare
 * queues has no dedupe of its own, so a send inserts here first and is dropped
 * when a row younger than the window is already there. rows past the window
 * are dead weight that `queue_dedupe_sweep` deletes, and a send re-claims one
 * in place before then. */
export const queue_dedupe = pgTable(
  "queue_dedupe",
  {
    key: text("key").primaryKey(),
    claimed_at: timestamptz_now("claimed_at"),
  },
  (t) => [index("queue_dedupe_claimed_at_idx").on(t.claimed_at)]
);

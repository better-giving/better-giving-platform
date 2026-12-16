import { index, pgTable, text } from "drizzle-orm/pg-core";
import { timestamptz_now } from "./columns";

/** Producers use a hash of the send key. Consumers prefix their claims
 * to record the start of work that cannot run twice. Both are swept after
 * the longer window, independently of the ledger's unique payment key. */
export const queue_dedupe = pgTable(
  "queue_dedupe",
  {
    key: text("key").primaryKey(),
    claimed_at: timestamptz_now("claimed_at"),
  },
  (t) => [index("queue_dedupe_claimed_at_idx").on(t.claimed_at)]
);

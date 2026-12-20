import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { timestamptz, timestamptz_now } from "./columns";
import { npos } from "./npo";

export const banking_apps = pgTable(
  "banking_apps",
  {
    id: text("id").primaryKey(),
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id, { onDelete: "cascade" }),
    status: text("status")
      .notNull()
      .default("under-review")
      .$type<"default" | "under-review" | "approved" | "rejected">(),
    bank_summary: text("bank_summary").notNull().default(""),
    bank_statement_url: text("bank_statement_url").notNull().default(""),
    rejection_reason: text("rejection_reason").notNull().default(""),
    date_created: timestamptz("date_created")
      .notNull()
      .default(sql`now()`),
    // when the row last moved state — submission, verdict, or promotion to the
    // npo's primary account. the admin list orders on this, not date_created.
    updated_at: timestamptz_now("updated_at"),
  },
  (t) => [
    check(
      "banking_apps_status_check",
      sql`${t.status} IN ('default', 'under-review', 'approved', 'rejected')`
    ),
    index("banking_apps_npo_id_status_idx").on(
      t.npo_id,
      t.status,
      t.date_created
    ),
    index("banking_apps_status_date_idx").on(t.status, t.date_created),
    index("banking_apps_status_updated_idx").on(t.status, t.updated_at),
    index("banking_apps_under_review_idx")
      .on(t.date_created)
      .where(sql`${t.status} = 'under-review'`),
  ]
);

/**
 * a bank account a member asked for over the partner api. it is not a
 * `banking_apps` row until the member confirms it, so nothing pays to it and
 * review never sees it while it waits. open while `confirmed_at` is null and
 * `expires_at` is ahead; a lapsed one does nothing, and goes when the same
 * account is asked for again.
 */
export const bank_change_requests = pgTable(
  "bank_change_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id, { onDelete: "cascade" }),
    wise_recipient_id: text("wise_recipient_id").notNull(),
    bank_summary: text("bank_summary").notNull(),
    bank_statement_url: text("bank_statement_url").notNull(),
    // the member's email: who confirms it. never logged or echoed
    requested_by: text("requested_by").notNull(),
    created_at: timestamptz_now("created_at"),
    expires_at: timestamptz("expires_at").notNull(),
    confirmed_at: timestamptz("confirmed_at"),
    token_hash: text("token_hash"),
    token_sent_at: timestamptz("token_sent_at"),
  },
  (t) => [
    index("bank_change_requests_npo_id_created_at_idx").on(
      t.npo_id,
      t.created_at
    ),
    uniqueIndex("bank_change_requests_token_hash_idx")
      .on(t.token_hash)
      .where(sql`${t.token_hash} is not null`),
    // one unconfirmed request per account: a lapsed one is cleared before
    // the next is filed, since the index can't see the clock
    uniqueIndex("bank_change_requests_npo_recipient_unconfirmed_idx")
      .on(t.npo_id, t.wise_recipient_id)
      .where(sql`${t.confirmed_at} is null`),
  ]
);

import { sql } from "drizzle-orm";
import {
  check,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { timestamptz, timestamptz_now } from "./columns";
import { npos } from "./npo";

export const HOSTED_SITE_STATES = [
  "requested",
  "creating",
  "live",
  "paused",
  "failed",
] as const;
export type HostedSiteState = (typeof HOSTED_SITE_STATES)[number];

/** one hosted site per nonprofit. `label` is the site's hostname label; the
 * unique index on it is what makes two nonprofits racing for one label end
 * with two labels (the loser's insert conflicts and it takes the next). the
 * reserved-word half of the label rule lives in `hosting/label.ts`; the check
 * here holds the shape half */
export const hosted_sites = pgTable(
  "hosted_sites",
  {
    npo_id: integer("npo_id")
      .primaryKey()
      .references(() => npos.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    state: text("state")
      .$type<HostedSiteState>()
      .notNull()
      .default("requested"),
    // what the site runs, as hosting last reported it
    version: text("version"),
    migration: text("migration"),
    release_id: text("release_id"),
    // the id of the partner key minted for the site, never the key
    partner_key_id: text("partner_key_id"),
    // the site's connector key, sealed under APP_API_ENCRYPTION_KEY; the
    // bearer Platform forwards a hosted nonprofit's connector requests with
    connector_key_sealed: text("connector_key_sealed"),
    last_error: text("last_error"),
    requested_at: timestamptz_now("requested_at"),
    // set once the site's event endpoint passed its signed test
    ready_at: timestamptz("ready_at"),
    refreshed_at: timestamptz("refreshed_at"),
    created_at: timestamptz_now("created_at"),
    updated_at: timestamptz_now("updated_at"),
  },
  (t) => [
    uniqueIndex("hosted_sites_label_key").on(t.label),
    check(
      "hosted_sites_label_shape",
      sql`${t.label} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(${t.label}) between 3 and 30 and ${t.label} !~ '^[0-9]+$' and ${t.label} !~ '^xn--'`
    ),
    check(
      "hosted_sites_state",
      sql`${t.state} in ('requested', 'creating', 'live', 'paused', 'failed')`
    ),
  ]
);

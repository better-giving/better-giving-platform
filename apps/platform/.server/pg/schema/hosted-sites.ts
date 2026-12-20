import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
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
    // legacy partner key id minted before hosted sites switched to the
    // `PartnerInternal` Service Binding; kept nullable for existing rows
    partner_key_id: text("partner_key_id"),
    // pending repair attempt tokens (`<attempt_uuid>@<epoch_s>`, plus any
    // legacy partner key ids from before the Service Binding switch), oldest
    // first. the newest entry owns the row while within the lease, and the
    // repair writes its credentials only while that entry is still last; a
    // success clears the list and revokes any legacy partner keys, a refusal
    // drops only its own entry
    repair_key_ids: text("repair_key_ids")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // the site's connector key, sealed under APP_API_ENCRYPTION_KEY; the
    // bearer Platform forwards a hosted nonprofit's connector requests with
    connector_key_sealed: text("connector_key_sealed"),
    // no longer read or written: Platform no longer signs in through the site.
    // the columns go in a later release than this one, since the deployment it
    // replaces still writes them. they held Platform's client at the site's
    // sign-in: its id, and the secret sealed like the connector key
    platform_client_id: text("platform_client_id"),
    platform_client_secret_sealed: text("platform_client_secret_sealed"),
    last_error: text("last_error"),
    requested_at: timestamptz_now("requested_at"),
    // set once the site's event endpoint passed its signed test
    ready_at: timestamptz("ready_at"),
    refreshed_at: timestamptz("refreshed_at"),
    // true when accepting an application created the row. the nonprofit then
    // has no admin, and its applicant sees the application in review, until
    // `opened_at` is set; the welcome email is its acceptance email. false for
    // a nonprofit that had its admin before it had a site
    from_application: boolean("from_application").notNull().default(false),
    // the first time the site was ready. unlike `ready_at` it is never cleared,
    // so a later repair takes nobody's admin away
    opened_at: timestamptz("opened_at"),
    // claimed just before the welcome email is sent, so it is sent once;
    // cleared again if that send fails, whatever the site's state
    welcomed_at: timestamptz("welcomed_at"),
    // the members' join links from the newest create answer that named them,
    // as sealed JSON. bearer links: held only until the email that carries
    // them is claimed for sending (put back if sending fails, but only while
    // the site is still live) or the platform marks the site failed; a failed
    // tenant reported by hosting keeps them. each link also expires; an
    // expired one is dropped whenever the row's links are next written
    join_links_sealed: text("join_links_sealed"),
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

/** a single-use photo link Platform hands the connector for a hosted
 * nonprofit's campaign. the site's own link token stays here, sealed; the
 * connector only ever holds the Platform token, whose hash is the key */
export const hosted_photo_links = pgTable(
  "hosted_photo_links",
  {
    id: text("id").primaryKey(),
    token_hash: text("token_hash").notNull().unique(),
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id, { onDelete: "cascade" }),
    site_token_sealed: text("site_token_sealed").notNull(),
    created_at: timestamptz_now("created_at"),
    expires_at: timestamptz("expires_at").notNull(),
    used_at: timestamptz("used_at"),
    // set once the site took the photo
    saved_at: timestamptz("saved_at"),
    // the campaign's name as the site gave it when the link was made; null
    // when that lookup failed, and the page then names the nonprofit
    campaign_name: text("campaign_name"),
  },
  (t) => [
    check(
      "hosted_photo_links_token_hash_hex",
      sql`${t.token_hash} ~ '^[0-9a-f]{64}$'`
    ),
    // the lookup a nonprofit's delete cascades through
    index("hosted_photo_links_npo_id_idx").on(t.npo_id),
  ]
);

/** no longer read or written: Platform no longer signs in through the site.
 * the table goes in a later release than this one, since the deployment it
 * replaces still uses it.
 *
 * a person signed in through a hosted site, with no Better Giving account.
 * the cookie holds a random token; the row's id is its sha-256, so a copy of
 * the table is no way in. the session reaches only `npo_id`'s allow-listed
 * pages, and it is valid only while `expires_at` is ahead and the site's
 * member list still names the email with money access */
export const site_sessions = pgTable(
  "site_sessions",
  {
    id: text("id").primaryKey(),
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    created_at: timestamptz_now("created_at"),
    expires_at: timestamptz("expires_at").notNull(),
  },
  (t) => [index("site_sessions_npo_id_idx").on(t.npo_id)]
);

/** no longer read or written: a bank-detail change needs no emailed code. the
 * table goes in a later release than this one, since the deployment it replaces
 * still uses it.
 *
 * the emailed code a site session needed before a bank-detail change. one row
 * per code sent; the newest of a session is the current one. `code_hash` is a
 * hash of the row id and the code, so the table holds no code. `wrong_tries`
 * only ever counts up, and a row stops working at five. `verified_at` opens
 * the form, `spent_at` closes it again after the one change */
export const site_bank_codes = pgTable(
  "site_bank_codes",
  {
    id: text("id").primaryKey(),
    session_id: text("session_id")
      .notNull()
      .references(() => site_sessions.id, { onDelete: "cascade" }),
    code_hash: text("code_hash").notNull(),
    sent_at: timestamptz_now("sent_at"),
    expires_at: timestamptz("expires_at").notNull(),
    wrong_tries: integer("wrong_tries").notNull().default(0),
    verified_at: timestamptz("verified_at"),
    spent_at: timestamptz("spent_at"),
  },
  (t) => [index("site_bank_codes_session_id_idx").on(t.session_id)]
);

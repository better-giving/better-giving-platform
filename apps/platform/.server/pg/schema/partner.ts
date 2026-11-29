import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { timestamptz, timestamptz_now } from "./columns";
import { npos } from "./npo";

export const partner_tenants = pgTable("partner_tenants", {
  npo_id: integer("npo_id")
    .primaryKey()
    .references(() => npos.id, { onDelete: "cascade" }),
  // the `whsec_…` secret events are signed with, as the aes-256-gcm envelope
  // `api_key_put` builds (queries/api-key.ts); never the plaintext
  event_secret: text("event_secret").notNull(),
  revision: integer("revision").notNull().default(0),
  fingerprint: text("fingerprint"),
  // the last `seq` handed to an event. a writer takes this row's lock to bump
  // it, and holds the lock to commit, so seqs rise in commit order
  event_seq: bigint("event_seq", { mode: "number" }).notNull().default(0),
  // where signed events are posted (a bare hostname). set by staff only,
  // never read from a tenant's request; null sends no push
  event_host: text("event_host"),
  created_at: timestamptz_now("created_at"),
});

/** one event a tenant's site is told of, kept for the pull. written in the
 * transaction of the change it reports. `(npo_id, seq)` is the cursor order;
 * `(npo_id, dedupe_key)` is what makes a repeated processor delivery write
 * nothing a second time */
export const partner_events = pgTable(
  "partner_events",
  {
    id: text("id").primaryKey(),
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id, { onDelete: "cascade" }),
    seq: bigint("seq", { mode: "number" }).notNull(),
    type: text("type").notNull(),
    dedupe_key: text("dedupe_key").notNull(),
    // the reversal's id, for `GET /reversals/{id}`; null on other events
    ref: text("ref"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    created_at: timestamptz_now("created_at"),
    delivered_at: timestamptz("delivered_at"),
    attempts: integer("attempts").notNull().default(0),
    next_attempt_at: timestamptz("next_attempt_at"),
    last_status: integer("last_status"),
    // set once the 72 hours of retries ran out; the pull still serves it
    abandoned_at: timestamptz("abandoned_at"),
  },
  (t) => [
    uniqueIndex("partner_events_npo_seq_idx").on(t.npo_id, t.seq),
    uniqueIndex("partner_events_npo_dedupe_idx").on(t.npo_id, t.dedupe_key),
    index("partner_events_ref_idx")
      .on(t.npo_id, t.ref, t.seq)
      .where(sql`${t.ref} is not null`),
    index("partner_events_due_idx")
      .on(t.next_attempt_at)
      .where(
        sql`${t.delivered_at} is null and ${t.abandoned_at} is null and ${t.next_attempt_at} is not null`
      ),
    // the 90-day cleanup
    index("partner_events_created_at_idx").on(t.created_at),
    // the sweep's give-up; small, as delivered and abandoned rows leave it
    index("partner_events_pending_created_at_idx")
      .on(t.created_at)
      .where(sql`${t.delivered_at} is null and ${t.abandoned_at} is null`),
  ]
);

export const partner_keys = pgTable(
  "partner_keys",
  {
    id: text("id").primaryKey(),
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id, { onDelete: "cascade" }),
    // sha-256 hex of the full key string; the key is not a column
    key_hash: text("key_hash").notNull().unique(),
    prefix: text("prefix").notNull(),
    last4: text("last4").notNull(),
    // null when provisioning minted the key, or once the minting user is deleted
    minted_by: text("minted_by").references(() => user.id, {
      onDelete: "set null",
    }),
    created_at: timestamptz_now("created_at"),
    last_used_at: timestamptz("last_used_at"),
    revoked_at: timestamptz("revoked_at"),
    revoked_by: text("revoked_by").references(() => user.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    check("partner_keys_key_hash_hex", sql`${t.key_hash} ~ '^[0-9a-f]{64}$'`),
    check("partner_keys_prefix_len", sql`char_length(${t.prefix}) = 8`),
    check("partner_keys_last4_len", sql`char_length(${t.last4}) = 4`),
    index("partner_keys_npo_id_live_idx")
      .on(t.npo_id)
      .where(sql`${t.revoked_at} is null`),
  ]
);

/** the four parts of a partner payment, in the integer minor units the site
 * sent them in */
export interface IPartnerAmount {
  gift: number;
  gift_fee_cover: number;
  contribution: number;
  contribution_fee_cover: number;
}

/** what the site names about a payment that checkout never looks up: its ids
 * are the site's own, so none is read as platform's */
export interface IPartnerAttribution {
  form: { id: string; name: string };
  campaign?: { id: string; name: string };
  program?: { id: string; name: string };
  tribute?: {
    kind: "honor" | "memory";
    honoree: string;
    notify?: { name: string; email: string };
  };
  contribution_offered: boolean;
  deployment_origin: string;
  page_origin?: string;
}

export interface IPartnerProviderState {
  customer_id?: string;
  /** null when the first attempt chose none */
  descriptor_suffix?: string | null;
}

/** the answer to `POST /payments`, kept to replay */
export interface IPartnerPaymentAnswer {
  id: string;
  client: { provider: "stripe" | "paypal" | "chariot"; token: string };
}

/** one payment a partner site asked for. `(npo_id, gift_id)` is the site's
 * idempotency identity: the row is claimed before any session is made, so two
 * requests for one gift can't both create one, and `response` is set once the
 * session exists */
export const partner_payments = pgTable(
  "partner_payments",
  {
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id, { onDelete: "cascade" }),
    gift_id: text("gift_id").notNull(),
    // hash of the method, currency, four parts, donor email and (for a DAF)
    // authorization: what a repeat must match
    fingerprint: text("fingerprint").notNull(),
    method: text("method").notNull(),
    currency: text("currency").notNull(),
    amount: jsonb("amount").$type<IPartnerAmount>().notNull(),
    attribution: jsonb("attribution").$type<IPartnerAttribution>().notNull(),
    // names the request holding the gift id; a takeover replaces it, and every
    // write by the holder is made under it
    claim_id: text("claim_id").notNull().default(sql`gen_random_uuid()::text`),
    // the donation the payment is for, minted with the claim: its row is
    // written once the session is made
    donation_id: text("donation_id"),
    // a DAF payment's Chariot grant: its webhook finds the donation by it
    grant_id: text("grant_id"),
    // the Connect session a DAF payment was authorized by: one payment each,
    // and the webhook's way back when the grant was made but never linked
    authorized_session_id: text("authorized_session_id"),
    response: jsonb("response").$type<IPartnerPaymentAnswer>(),
    created_at: timestamptz_now("created_at"),
    claimed_at: timestamptz_now("claimed_at"),
    // what a Stripe payment chose on its first attempt (customer, descriptor
    // suffix), so a retry under the same idempotency keys sends the same params
    provider_state: jsonb("provider_state").$type<IPartnerProviderState>(),
    // set when a voided PayPal order was replaced under its gift id: the row
    // stays, under a renamed gift id, so the old payment id still reads
    superseded_at: timestamptz("superseded_at"),
  },
  (t) => [
    primaryKey({ columns: [t.npo_id, t.gift_id] }),
    uniqueIndex("partner_payments_donation_id_idx").on(t.donation_id),
    uniqueIndex("partner_payments_session_id_idx")
      .on(t.authorized_session_id)
      .where(sql`${t.authorized_session_id} is not null`),
    uniqueIndex("partner_payments_grant_id_idx")
      .on(t.grant_id)
      .where(sql`${t.grant_id} is not null`),
  ]
);

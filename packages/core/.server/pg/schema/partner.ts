import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { timestamptz, timestamptz_now } from "./columns";
import { donations } from "./donation";
import { npos } from "./npo";

export const partner_tenants = pgTable("partner_tenants", {
  npo_id: integer("npo_id")
    .primaryKey()
    .references(() => npos.id, { onDelete: "cascade" }),
  // the `whsec_…` secret as the aes-256-gcm envelope `api_key_put` builds
  // (queries/api-key.ts); never the plaintext. no delivery reads it since
  // `partner_webhook_endpoints` carried it over (each endpoint holds its own
  // sealed secret), but the first key mint still writes it, so it can only be
  // dropped after `mint_key` stops
  event_secret: text("event_secret").notNull(),
  revision: integer("revision").notNull().default(0),
  fingerprint: text("fingerprint"),
  // the last `seq` handed to an event. a writer takes this row's lock to bump
  // it, and holds the lock to commit, so seqs rise in commit order
  event_seq: bigint("event_seq", { mode: "number" }).notNull().default(0),
  // events are no longer posted here: an endpoint's `url` is where they go, and
  // `partner_webhook_endpoints` carried this over. staff still set it, and
  // wallet-hosts.ts keeps it on the nonprofit's wallet hosts on every put,
  // counted toward the cap, so it can only be dropped once that host comes
  // from elsewhere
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
    // the 90-day cleanup
    index("partner_events_created_at_idx").on(t.created_at),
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
    notify?: { name: string; email: string; message?: string };
  };
  contribution_offered: boolean;
  deployment_origin: string;
  page_origin?: string;
}

/** where a crypto donor sends the coin, as `POST /payments` answers it */
export interface IPartnerDeposit {
  address: string;
  memo: string | null;
  coin: string;
  network: string;
  /** decimal strings, in the coin */
  coin_amount: string;
  gift_coin_amount?: string;
  /** iso; the deposit is watched until then */
  valid_until: string;
}

export interface IPartnerProviderState {
  customer_id?: string;
  /** null when the first attempt chose none */
  descriptor_suffix?: string | null;
  /** a crypto payment's deposit, kept the moment it is made so a retry
   * answers it rather than making a second one. `via_extra` is the donation's
   * processor ref (the nowpayments payment id) */
  deposit?: IPartnerDeposit & { via_extra: string; usdpu: number };
}

/** a gift the donor sends by mail or through their broker or IRA custodian, as
 * they pledged it: `reference` is what they quote there, or write in a check's
 * memo */
export type IPartnerPledge =
  | {
      method: "stock";
      reference: string;
      ticker: string;
      /** decimal strings. `shares` is the whole transfer, the contribution's
       * part included */
      shares: string;
      contribution_shares?: string;
    }
  | {
      method: "ira_qcd";
      reference: string;
      /** the whole distribution, in usd cents */
      amount_minor: number;
      custodian?: string;
    }
  | {
      method: "check";
      reference: string;
      /** the whole check, in usd cents */
      amount_minor: number;
    };

/** the answer to `POST /payments`, kept to replay */
export interface IPartnerPaymentAnswer {
  id: string;
  client: {
    provider: "stripe" | "paypal" | "chariot" | "crypto" | "pledge";
    token: string;
  };
  deposit?: IPartnerDeposit;
  pledge?: IPartnerPledge;
  /** `POST /recurring`'s answer, whose `id` is the recurring gift's */
  customer_id?: string;
  state?: "pending";
  started_at?: string;
}

/** what arrived on a crypto payment, and the four parts restated at its
 * value. `amount` is ours: the wire's `arrival` carries the rest */
export interface IPartnerArrival {
  coin: string;
  coin_amount: string;
  valued_by: "arrival_rate" | "processor_estimate";
  /** the payment id of the first deposit to the same address */
  repeat_of: string | null;
  amount: IPartnerAmount;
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
    // hash of the method, currency, four parts, donor email, what the method
    // adds (a DAF's authorization, a stock's shares) and a recurring gift's
    // interval and donor page: what a repeat must match
    fingerprint: text("fingerprint").notNull(),
    method: text("method").notNull(),
    currency: text("currency").notNull(),
    amount: jsonb("amount").$type<IPartnerAmount>().notNull(),
    attribution: jsonb("attribution").$type<IPartnerAttribution>().notNull(),
    // names the request holding the gift id; a takeover replaces it, and every
    // write by the holder is made under it
    claim_id: text("claim_id")
      .notNull()
      .default(sql`gen_random_uuid()::text`),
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
    // a crypto payment's settled deposit, written with its settle
    arrival: jsonb("arrival").$type<IPartnerArrival>(),
    // when the donor of a pledge said they mailed it, or asked their broker or
    // custodian to send it: staff are mailed once, by the request that stamps it
    told_at: timestamptz("told_at"),
    // the recurring gift this row is the plan of, or one collection of
    recurring_id: text("recurring_id"),
    // the request's `Idempotency-Key`, when it sent one: kept for good, one
    // gift per key per nonprofit
    idempotency_key: text("idempotency_key"),
    // the paypal order staff were last alerted of a failing capture for: one
    // alert per order, however often paypal redelivers its approval
    capture_alert_order_id: text("capture_alert_order_id"),
    // whether the site's form showed the contribution row on this payment.
    // settlement charges the base fee only when it was off. null on rows
    // from before this column: `attribution.contribution_offered` holds the
    // same answer there, and is what settlement reads
    contribution_row: boolean("contribution_row"),
    // the donor's private page for this payment on the nonprofit's own site,
    // when the site sent one. whoever holds it can open the gift, so it goes
    // only to the gift's own donor, never into an answer, an event or a log
    gift_url: text("gift_url"),
    // `donation_id` once the payment is recorded, null before. an unrecorded
    // claim holds an id minted ahead of its donation row, which a foreign key
    // on `donation_id` itself would refuse; this column holds the key to the
    // donation row of every payment that has one
    recorded_donation_id: text("recorded_donation_id")
      .generatedAlwaysAs(
        sql`case when response is not null then donation_id end`
      )
      .references(() => donations.id),
  },
  (t) => [
    primaryKey({ columns: [t.npo_id, t.gift_id] }),
    check(
      "partner_payments_method_check",
      sql`${t.method} in ('card','ach','apple_pay','google_pay','paypal','venmo','daf','crypto','stock','ira_qcd','check')`
    ),
    check(
      "partner_payments_currency_upper_check",
      sql`${t.currency} = upper(${t.currency})`
    ),
    // a recorded payment names the donation it made
    check(
      "partner_payments_recorded_donation_check",
      sql`${t.response} is null or ${t.donation_id} is not null`
    ),
    uniqueIndex("partner_payments_idempotency_key_idx")
      .on(t.npo_id, t.idempotency_key)
      .where(sql`${t.idempotency_key} is not null`),
    uniqueIndex("partner_payments_donation_id_idx").on(t.donation_id),
    uniqueIndex("partner_payments_session_id_idx")
      .on(t.authorized_session_id)
      .where(sql`${t.authorized_session_id} is not null`),
    uniqueIndex("partner_payments_grant_id_idx")
      .on(t.grant_id)
      .where(sql`${t.grant_id} is not null`),
  ]
);

/** a failed collection of a recurring gift, as the wire's `failed_attempt` */
export interface IPartnerFailedAttempt {
  /** the collection being retried: the same across its attempts */
  attempt_key: string;
  attempt_count: number;
  next_retry_at: string | null;
  failed_at: string;
  amount: IPartnerAmount;
  currency: string;
}

/** what can still charge an ended gift's donor at its processor */
export type PartnerStopKind =
  | "stripe_subscription"
  | "stripe_setup_intent"
  | "paypal_subscription";

/** a recurring gift a partner site asked for through `POST /recurring`. its
 * plan is the `partner_payments` row of the same `gift_id`, whose donation is
 * the subscription's order and first collection; the processor's webhooks move
 * this row */
export const partner_recurring = pgTable(
  "partner_recurring",
  {
    id: text("id").primaryKey(),
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id, { onDelete: "cascade" }),
    gift_id: text("gift_id").notNull(),
    // the subscription's order donation
    order_id: text("order_id").notNull().unique(),
    interval: text("interval")
      .$type<"weekly" | "monthly" | "yearly">()
      .notNull(),
    donor_page_url: text("donor_page_url").notNull(),
    customer_id: text("customer_id").notNull(),
    // pending until the first collection; lapsed and ended are final
    state: text("state")
      .$type<"pending" | "active" | "lapsed" | "ended">()
      .notNull()
      .default("pending"),
    started_at: timestamptz_now("started_at"),
    latest_payment_id: text("latest_payment_id"),
    next_charge_at: timestamptz("next_charge_at"),
    failed_attempt: jsonb("failed_attempt").$type<IPartnerFailedAttempt>(),
    ended_at: timestamptz("ended_at"),
    end_reason: text("end_reason"),
    // what the ending left to stop at the processor, written with the ending
    // and retried by the partner-events cron until the processor confirms it
    stop_kind: text("stop_kind").$type<PartnerStopKind>(),
    stop_id: text("stop_id"),
    stop_attempts: integer("stop_attempts").notNull().default(0),
    stop_last_error: text("stop_last_error"),
    stop_next_at: timestamptz("stop_next_at"),
    stop_confirmed_at: timestamptz("stop_confirmed_at"),
    // staff were told the stop keeps failing; set once per target
    stop_alerted_at: timestamptz("stop_alerted_at"),
  },
  (t) => [
    uniqueIndex("partner_recurring_npo_gift_idx").on(t.npo_id, t.gift_id),
    index("partner_recurring_stop_due_idx")
      .on(t.stop_next_at)
      .where(sql`${t.stop_id} is not null and ${t.stop_confirmed_at} is null`),
    check(
      "partner_recurring_stop_kind",
      sql`${t.stop_kind} in ('stripe_subscription', 'stripe_setup_intent', 'paypal_subscription')`
    ),
    check(
      "partner_recurring_state",
      sql`${t.state} in ('pending', 'active', 'lapsed', 'ended')`
    ),
    // a final state is exactly an ended gift: the code reads "has ended" from
    // ended_at, the wire reads state
    check(
      "partner_recurring_ended",
      sql`(${t.state} in ('lapsed', 'ended')) = (${t.ended_at} is not null)`
    ),
    check(
      "partner_recurring_interval",
      sql`${t.interval} in ('weekly', 'monthly', 'yearly')`
    ),
  ]
);

/** a wallet's state on a Stripe payment method domain, as Stripe reported it */
export interface IWalletStatus {
  status: string;
  error_message: string | null;
}

export type WalletName = "apple_pay" | "google_pay" | "link";

/** one embedding hostname, account-wide: the one Stripe payment method domain
 * every nonprofit using it shares. `next_attempt_at` is the write queue: a
 * host with one is due for the registry's writer, which settles its Stripe
 * domain to whether any nonprofit is allowed on it */
export const partner_wallet_hosts = pgTable(
  "partner_wallet_hosts",
  {
    host: text("host").primaryKey(),
    stripe_domain_id: text("stripe_domain_id").unique(),
    // true only when this registry's create made the Stripe domain: only those
    // are ever disabled. one found already on Stripe (by the writer's list or
    // the sweep) stays false and is left as it is
    created_by_registry: boolean("created_by_registry")
      .notNull()
      .default(false),
    enabled: boolean("enabled").notNull().default(false),
    wallets: jsonb("wallets").$type<Record<WalletName, IWalletStatus>>(),
    checked_at: timestamptz("checked_at"),
    next_attempt_at: timestamptz("next_attempt_at"),
    attempts: integer("attempts").notNull().default(0),
    // the writer's lease on the host while it talks to Stripe
    claimed_until: timestamptz("claimed_until"),
    created_at: timestamptz_now("created_at"),
  },
  (t) => [
    index("partner_wallet_hosts_due_idx")
      .on(t.next_attempt_at)
      .where(sql`${t.next_attempt_at} is not null`),
    // a mixed-case twin would be a second row for one Stripe domain
    check("partner_wallet_hosts_host_lower", sql`${t.host} = lower(${t.host})`),
  ]
);

/** a nonprofit's use of a wallet host: one it listed, or its hosted site's or
 * the site host staff set, which every put keeps whether listed or not. every
 * one is allowed: a wallet on it only takes gifts to this nonprofit. nothing
 * reads `review`, `reviewed_by` or `reviewed_at`: they stay while the release
 * before can still write them, and a later release drops them */
export const partner_wallet_host_npos = pgTable(
  "partner_wallet_host_npos",
  {
    host: text("host")
      .notNull()
      .references(() => partner_wallet_hosts.host, { onDelete: "cascade" }),
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id, { onDelete: "cascade" }),
    review: text("review")
      .$type<"auto" | "approved" | "waiting" | "refused">()
      .notNull()
      .default("auto"),
    reviewed_by: text("reviewed_by").references(() => user.id, {
      onDelete: "set null",
    }),
    reviewed_at: timestamptz("reviewed_at"),
    created_at: timestamptz_now("created_at"),
  },
  (t) => [
    primaryKey({ columns: [t.host, t.npo_id] }),
    index("partner_wallet_host_npos_npo_idx").on(t.npo_id),
    check(
      "partner_wallet_host_npos_review",
      sql`${t.review} in ('auto', 'approved', 'waiting', 'refused')`
    ),
  ]
);

export const WEBHOOK_STATES = [
  "enabled",
  "awaiting_test",
  "paused",
  "disabled",
] as const;
export type WebhookState = (typeof WEBHOOK_STATES)[number];

export const WEBHOOK_RESULTS = [
  "delivered",
  "failed",
  "retrying",
  "abandoned",
] as const;
export type WebhookResult = (typeof WEBHOOK_RESULTS)[number];

/** a place a nonprofit's events are posted. a tenant has up to three, whatever
 * their state. only `enabled` ones are sent to; a signed test answered with a 2xx
 * is what enables one. secrets are the sealed envelope `keys.ts` builds */
export const partner_webhook_endpoints = pgTable(
  "partner_webhook_endpoints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    event_types: text("event_types").array().notNull(),
    state: text("state").$type<WebhookState>().notNull(),
    secret_sealed: text("secret_sealed").notNull(),
    // a rotation's old secret, signing beside the new one until
    // `previous_secret_until`
    previous_secret_sealed: text("previous_secret_sealed"),
    previous_secret_until: timestamptz("previous_secret_until"),
    // failed deliveries in a row; 14 disables the endpoint
    consecutive_failures: integer("consecutive_failures").notNull().default(0),
    last_success_at: timestamptz("last_success_at"),
    last_failure_at: timestamptz("last_failure_at"),
    last_failure_status: integer("last_failure_status"),
    created_at: timestamptz_now("created_at"),
    // the staff user who registered it; null for the partner's own and for
    // onboarding
    created_by: text("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    updated_at: timestamptz_now("updated_at"),
  },
  (t) => [
    index("partner_webhook_endpoints_npo_idx").on(t.npo_id, t.created_at),
    check(
      "partner_webhook_endpoints_state",
      sql`${t.state} in ('enabled', 'awaiting_test', 'paused', 'disabled')`
    ),
  ]
);

/** one event's delivery to one endpoint, with its own attempts, backoff and
 * 72-hour window. a signed test is a row too (`event_id` `test_…`, no event
 * behind it) and is never retried */
export const partner_webhook_deliveries = pgTable(
  "partner_webhook_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    endpoint_id: uuid("endpoint_id")
      .notNull()
      .references(() => partner_webhook_endpoints.id, { onDelete: "cascade" }),
    event_id: text("event_id").notNull(),
    event_type: text("event_type").notNull(),
    result: text("result").$type<WebhookResult>().notNull(),
    attempts: integer("attempts").notNull().default(0),
    // when the row was first queued, then the time of each attempt (a resend or
    // a resume leaves it alone). the log sorts by `occurred_at`, not this. the
    // 72-hour window runs from `created_at`, which a resend, a resume or a
    // passing test resets
    last_attempt_at: timestamptz_now("last_attempt_at"),
    last_status: integer("last_status"),
    next_attempt_at: timestamptz("next_attempt_at"),
    created_at: timestamptz_now("created_at"),
    // when the delivery first entered the log: never changes, so a retry or a
    // resend cannot move a row between pages. the event's own time for a push
    occurred_at: timestamptz_now("occurred_at"),
    // the lease an attempt in flight holds (`LEASE_MS`): a resend is refused
    // while it holds, and the sweep leaves the row alone. unrelated to the wait
    // before a retry, which is `next_attempt_at`
    claimed_until: timestamptz("claimed_until"),
  },
  (t) => [
    uniqueIndex("partner_webhook_deliveries_endpoint_event_idx").on(
      t.endpoint_id,
      t.event_id
    ),
    // the log's order: (occurred_at, id) never moves, so paging is stable
    index("partner_webhook_deliveries_log_idx").on(
      t.endpoint_id,
      t.occurred_at.desc(),
      t.id.desc()
    ),
    // the 90-day delete follows `occurred_at`, and nothing else leads with it
    index("partner_webhook_deliveries_occurred_at_idx").on(t.occurred_at),
    // no sweep query reads it (the 72-hour give-up reads the due index)
    index("partner_webhook_deliveries_created_at_idx").on(t.created_at),
    index("partner_webhook_deliveries_due_idx")
      .on(t.next_attempt_at)
      .where(
        sql`${t.result} = 'retrying' and ${t.next_attempt_at} is not null`
      ),
    check(
      "partner_webhook_deliveries_result",
      sql`${t.result} in ('delivered', 'failed', 'retrying', 'abandoned')`
    ),
  ]
);

/** the people a hosted site says are on its nonprofit's team: the site's
 * whole list as of its highest `version`, emails lower-cased and de-duplicated.
 * the site owns the version; an older or equal one writes nothing */
export const partner_members = pgTable("partner_members", {
  npo_id: integer("npo_id")
    .primaryKey()
    .references(() => npos.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  emails: text("emails").array().notNull(),
  // each person with the permissions the site gave them: `[{ email,
  // permissions: ["money"] }]`. a permission is a name in that set, so a later
  // one needs no new column. `emails` stays the plain list of the same people
  members: jsonb("members")
    .$type<Array<{ email: string; permissions: string[] }>>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  updated_at: timestamptz_now("updated_at"),
});

/** one logical dashboard write per `(npo_id, Idempotency-Key)`, kept 24
 * hours: a `pending` claim is taken before the write runs, and a `stored`
 * row carries the answer a replay returns */
export const partner_dashboard_idempotency = pgTable(
  "partner_dashboard_idempotency",
  {
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id, { onDelete: "cascade" }),
    idem_key: text("idem_key").notNull(),
    request_hash: text("request_hash").notNull(),
    status: text("status").$type<"pending" | "stored">().notNull(),
    response_status: integer("response_status"),
    response_body: jsonb("response_body").$type<Record<string, unknown>>(),
    created_at: timestamptz_now("created_at"),
  },
  (t) => [
    primaryKey({ columns: [t.npo_id, t.idem_key] }),
    // every write clears the rows past their day
    index("partner_dashboard_idempotency_created_at_idx").on(t.created_at),
    check(
      "partner_dashboard_idempotency_status_check",
      sql`${t.status} in ('pending', 'stored')`
    ),
    check(
      "partner_dashboard_idempotency_response_check",
      sql`(
        ${t.status} = 'pending'
        and ${t.response_status} is null
        and ${t.response_body} is null
      ) or (
        ${t.status} = 'stored'
        and ${t.response_status} is not null
        and ${t.response_body} is not null
      )`
    ),
  ]
);

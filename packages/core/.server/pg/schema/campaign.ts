import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type {
  ISupporterAnswer,
  ISupporterPage,
  TCampaignStatus,
  TCampaignType,
  TSupporterCampaignState,
} from "@/campaign";
import type { DonateMethodId, IIncrement, TFrequency } from "@/schemas";
import { user } from "./auth";
import { numeric_as_number, timestamptz, timestamptz_now } from "./columns";
import { funds } from "./fund";
import { npos } from "./npo";
import { programs } from "./program";

export type { TCampaignStatus, TCampaignType };

export const campaigns = pgTable(
  "campaigns",
  {
    id: text("id").primaryKey(),
    owner_npo_id: integer("owner_npo_id").references(() => npos.id),
    owner_user_id: text("owner_user_id").references(() => user.id),
    creator_id: text("creator_id")
      .notNull()
      .references(() => user.id),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    campaign_type: text("campaign_type").$type<TCampaignType | null>(),
    description_pt: text("description_pt").notNull().default("[]"),
    description_v2: text("description_v2"),
    banner: text("banner"),
    logo: text("logo"),
    videos: text("videos")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    status: text("status").$type<TCampaignStatus>().notNull().default("draft"),
    published_at: timestamptz("published_at"),
    ends_at: timestamptz("ends_at"),
    spam_score: numeric_as_number("spam_score", { precision: 5, scale: 2 }),
    donate_methods: text("donate_methods").array().$type<DonateMethodId[]>(),
    donate_frequencies: text("donate_frequencies")
      .array()
      .$type<TFrequency[]>(),
    increments: jsonb("increments").$type<IIncrement[] | null>(),
    target_number: numeric_as_number("target_number", {
      precision: 38,
      scale: 18,
    }),
    target_smart: boolean("target_smart"),
    hide_bg_tip: boolean("hide_bg_tip").notNull().default(false),
    program_id: text("program_id").references(() => programs.id, {
      onDelete: "set null",
    }),
    program_name: text("program_name"),
    // the org fund this campaign was folded from, if any; its historic gifts
    // (settled dists carrying `fund_id`) still count toward the campaign total
    legacy_fund_id: text("legacy_fund_id")
      .unique()
      .references(() => funds.id),
    created_at: timestamptz_now("created_at"),
    updated_at: timestamptz_now("updated_at"),
  },
  (t) => [
    check(
      "owner_xor",
      sql`num_nonnulls(${t.owner_npo_id}, ${t.owner_user_id}) = 1`
    ),
    check(
      "campaigns_type_check",
      sql`${t.campaign_type} IS NULL OR ${t.campaign_type} IN ('year_end','emergency','building','event','tribute','monthly','program','other')`
    ),
    check(
      "campaigns_status_check",
      sql`${t.status} IN ('draft','live','ended')`
    ),
    check(
      "target_xor",
      sql`num_nonnulls(${t.target_number}, ${t.target_smart}) <= 1`
    ),
    uniqueIndex("campaigns_owner_npo_slug_idx")
      .on(t.owner_npo_id, sql`LOWER(${t.slug})`)
      .where(sql`${t.owner_npo_id} IS NOT NULL`),
    uniqueIndex("campaigns_owner_user_slug_idx")
      .on(t.owner_user_id, sql`LOWER(${t.slug})`)
      .where(sql`${t.owner_user_id} IS NOT NULL`),
    index("campaigns_owner_npo_id_idx").on(t.owner_npo_id),
    index("campaigns_creator_id_idx").on(t.creator_id),
  ]
);

export const campaign_members = pgTable(
  "campaign_members",
  {
    campaign_id: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.campaign_id, t.npo_id] }),
    index("campaign_members_npo_id_idx").on(t.npo_id),
  ]
);

// a campaign a supporter writes for a nonprofit. it gets its `campaigns` row,
// under the same id, only when the nonprofit approves it.
export const supporter_campaigns = pgTable(
  "supporter_campaigns",
  {
    id: text("id").primaryKey(),
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id),
    supporter_id: text("supporter_id")
      .notNull()
      .references(() => user.id),
    // "approved" from the first approval on, for good
    state: text("state")
      .$type<TSupporterCampaignState>()
      .notNull()
      .default("draft"),
    // the version being written or sent; null when the approved one is all there is
    page: jsonb("page").$type<ISupporterPage>(),
    // the request the nonprofit has yet to answer
    request_id: text("request_id"),
    sent_at: timestamptz("sent_at"),
    last_answer: jsonb("last_answer").$type<ISupporterAnswer>(),
    // every request the nonprofit declined, kept once `last_answer` is cleared,
    // so an old link never says the supporter withdrew it
    declined_requests: text("declined_requests")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // set when a person ends it. an end by date is read off `campaigns.ends_at`
    ended_at: timestamptz("ended_at"),
    ended_by: text("ended_by").$type<"npo" | "supporter">(),
    ended_message: text("ended_message"),
    created_at: timestamptz_now("created_at"),
    updated_at: timestamptz_now("updated_at"),
  },
  (t) => [
    check(
      "supporter_campaigns_state_check",
      sql`${t.state} IN ('draft','waiting','declined','approved')`
    ),
    check(
      "supporter_campaigns_request_check",
      sql`(${t.request_id} IS NULL) = (${t.sent_at} IS NULL) AND CASE ${t.state} WHEN 'waiting' THEN ${t.request_id} IS NOT NULL WHEN 'approved' THEN true ELSE ${t.request_id} IS NULL END`
    ),
    check(
      "supporter_campaigns_page_check",
      sql`(${t.page} IS NULL) = (${t.state} = 'approved' AND ${t.request_id} IS NULL)`
    ),
    check(
      "supporter_campaigns_ended_check",
      sql`CASE WHEN ${t.ended_at} IS NULL THEN num_nonnulls(${t.ended_by}, ${t.ended_message}) = 0 ELSE ${t.state} = 'approved' AND ${t.request_id} IS NULL AND ${t.ended_by} IS NOT NULL AND ${t.ended_by} IN ('npo','supporter') END`
    ),
    // no two waiting requests of one nonprofit ask for the same link
    uniqueIndex("supporter_campaigns_waiting_slug_idx")
      .on(t.npo_id, sql`LOWER(${t.page}->>'slug')`)
      .where(sql`${t.state} = 'waiting'`),
    index("supporter_campaigns_npo_id_idx").on(t.npo_id),
    index("supporter_campaigns_supporter_id_idx").on(t.supporter_id),
  ]
);

// who approved what, one row per approval. append only: no later approval or
// ending changes or removes one
export const campaign_approvals = pgTable(
  "campaign_approvals",
  {
    id: text("id").primaryKey(),
    campaign_id: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "restrict" }),
    npo_id: integer("npo_id")
      .notNull()
      .references(() => npos.id),
    kind: text("kind").$type<"campaign" | "changes">().notNull(),
    approved_by: text("approved_by")
      .notNull()
      .references(() => user.id),
    approver_name: text("approver_name").notNull(),
    approved_at: timestamptz_now("approved_at"),
    request_id: text("request_id").notNull().unique(),
    // the exact version approved
    page: jsonb("page").$type<ISupporterPage>().notNull(),
    // the sentence shown beside the approve button
    statement: text("statement").notNull(),
  },
  (t) => [
    check(
      "campaign_approvals_kind_check",
      sql`${t.kind} IN ('campaign','changes')`
    ),
    index("campaign_approvals_campaign_id_idx").on(t.campaign_id),
  ]
);

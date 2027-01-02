import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { parse, safeParse } from "valibot";
import {
  type ISupporterAnswer,
  type ISupporterPage,
  supporter_message,
  supporter_page,
  supporter_page_changes,
  type TSupporterCampaignStatus,
} from "@/campaign/supporter";
import { to_text } from "@/helpers/portable-text";
import { fund_open } from "../../hosting/public";
import { db } from "../db";
import { is_unique_violation } from "../errors";
import { user } from "../schema/auth";
import {
  campaign_approvals,
  campaign_members,
  campaigns,
  supporter_campaigns,
} from "../schema/campaign";
import { npos } from "../schema/npo";
import { registrations } from "../schema/registration";
import { v_campaign_total_usd } from "../schema/views";
import {
  campaign_accepts,
  campaign_columns,
  campaign_donor_counts,
  campaign_slug_taken,
  type ICampaignRow,
  next_updated_at,
  present,
} from "./campaign";
import type { DbOrTx, Tx } from "./helpers";
import { reachable_npos } from "./npo-access";

type Row = typeof supporter_campaigns.$inferSelect;
type Set = Partial<typeof supporter_campaigns.$inferInsert>;
type Campaign = Pick<
  typeof campaigns.$inferSelect,
  | "name"
  | "slug"
  | "description_pt"
  | "videos"
  | "banner"
  | "target_number"
  | "ends_at"
  | "increments"
> & { target_smart: boolean | null };

const now_iso = () => new Date().toISOString();

const set = (tx: Tx, id: string, values: Set) =>
  tx
    .update(supporter_campaigns)
    .set({ ...values, updated_at: now_iso() })
    .where(eq(supporter_campaigns.id, id));

const no_request = { request_id: null, sent_at: null } satisfies Set;

/** writes take their locks in one order: the supporter campaign, the
 * nonprofit, then the campaign */
async function lock(tx: Tx, id: string, owner: SQL): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(supporter_campaigns)
    .where(and(eq(supporter_campaigns.id, id), owner))
    .for("update");
  return row;
}

const by_supporter = (id: string) => eq(supporter_campaigns.supporter_id, id);
const by_npo = (id: number) => eq(supporter_campaigns.npo_id, id);
const by_id = (id: string) => eq(supporter_campaigns.id, id);

async function lock_npo(tx: Tx, id: number) {
  await tx
    .select({ id: npos.id })
    .from(npos)
    .where(eq(npos.id, id))
    .for("no key update");
}

/** whether the nonprofit takes a new request. read after `lock_npo`, not in
 * it: a locking read that waited still sees `hosted_sites` as it was before */
async function takes_requests(tx: Tx, id: number): Promise<boolean> {
  const rows = await tx
    .select({ id: npos.id })
    .from(npos)
    .where(and(eq(npos.id, id), npos.published, fund_open()));
  return rows.length > 0;
}

/** the live campaign of an approved row; undefined once it has ended, by hand
 * or by its end date */
async function lock_live(tx: Tx, row: Row) {
  if (row.state !== "approved") return undefined;
  const [campaign] = await tx
    .select()
    .from(campaigns)
    .where(eq(campaigns.id, row.id))
    .for("no key update");
  return campaign && campaign_accepts(campaign, new Date())
    ? campaign
    : undefined;
}

/** whether a page can no longer be approved, its own end date being over */
export const date_passed = (page: ISupporterPage) =>
  page.ends_at !== null && Date.parse(page.ends_at) <= Date.now();

/** an approved campaign as the page its supporter wrote */
export const page_of = (c: Campaign): ISupporterPage => ({
  name: c.name,
  slug: c.slug,
  story: c.description_pt,
  story_text: to_text(c.description_pt),
  videos: c.videos,
  banner: c.banner,
  target_number: c.target_number,
  target_smart: c.target_smart || null,
  ends_at: c.ends_at,
  increments: c.increments ?? [],
});

/** the columns a page fills. the campaign's other settings aren't the
 * supporter's to choose, so they stay null or default */
const columns_of = (page: ISupporterPage) => ({
  name: page.name,
  slug: page.slug,
  description_pt: page.story,
  description_v2: page.story_text,
  videos: page.videos,
  banner: page.banner,
  target_number: page.target_number,
  target_smart: page.target_smart,
  ends_at: page.ends_at,
  increments: page.increments,
});

/** a new draft; `page` needs only a name */
export async function sc_create(input: {
  npo_id: number;
  supporter_id: string;
  page: ISupporterPage;
}): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(supporter_campaigns).values({ id, ...input });
  return id;
}

/** saves a draft or a declined page. `npo_id` moves it to another nonprofit;
 * a declined page moved there is a draft again, as the answer wasn't theirs */
export async function sc_save(
  supporter_id: string,
  id: string,
  page: ISupporterPage,
  npo_id?: number
): Promise<"ok" | "refused"> {
  return db.transaction(async (tx) => {
    const row = await lock(tx, id, by_supporter(supporter_id));
    if (row?.state !== "draft" && row?.state !== "declined") return "refused";
    const moved = npo_id !== undefined && npo_id !== row.npo_id;
    await set(tx, id, {
      page,
      ...(moved ? { npo_id, state: "draft", last_answer: null } : {}),
    });
    return "ok";
  });
}

export type TSendResult =
  | { request_id: string }
  | "slug_taken"
  | "npo_closed"
  | "refused"
  | "unchanged";

/** sends a page for approval: a first send, one more after a decline, or
 * changes to a live campaign. `page` is one `supporter_page_to_send` accepted.
 * a refusal stores nothing, so a caller that promises the draft is kept saves
 * it first */
export async function sc_send(
  supporter_id: string,
  id: string,
  page: ISupporterPage
): Promise<TSendResult> {
  try {
    return await db.transaction(async (tx): Promise<TSendResult> => {
      const row = await lock(tx, id, by_supporter(supporter_id));
      if (!row || row.request_id || date_passed(page)) return "refused";
      const request_id = crypto.randomUUID();
      const sent = { request_id, sent_at: now_iso(), last_answer: null };

      if (row.state === "approved") {
        const campaign = await lock_live(tx, row);
        if (!campaign) return "refused";
        const current = page_of(campaign);
        const changes = supporter_page_changes(current, page);
        if (changes.includes("slug")) return "refused";
        if (changes.length === 0) return "unchanged";
        await set(tx, id, { ...sent, page: { ...page, slug: current.slug } });
        return { request_id };
      }

      await lock_npo(tx, row.npo_id);
      if (!(await takes_requests(tx, row.npo_id))) return "npo_closed";
      if (await campaign_slug_taken(row.npo_id, page.slug, id, tx)) {
        return "slug_taken";
      }
      await set(tx, id, { ...sent, state: "waiting", page });
      return { request_id };
    });
  } catch (err) {
    if (is_unique_violation(err, "supporter_campaigns_waiting_slug_idx")) {
      return "slug_taken";
    }
    throw err;
  }
}

/** takes back what waits: a page becomes a draft again, changes are discarded */
export async function sc_withdraw(
  supporter_id: string,
  id: string
): Promise<"ok" | "refused"> {
  return db.transaction(async (tx) => {
    const row = await lock(tx, id, by_supporter(supporter_id));
    if (!row?.request_id) return "refused";
    await set(tx, id, {
      ...no_request,
      ...(row.state === "approved" ? { page: null } : { state: "draft" }),
    });
    return "ok";
  });
}

/** why a request no longer waits */
export type TStaleRequest = "withdrawn" | "declined" | { already: string };

async function stale_request(
  conn: DbOrTx,
  id: string,
  request_id: string
): Promise<TStaleRequest> {
  const [row] = await conn
    .select({
      declined: supporter_campaigns.declined_requests,
      approver: campaign_approvals.approver_name,
    })
    .from(supporter_campaigns)
    .leftJoin(
      campaign_approvals,
      and(
        eq(campaign_approvals.campaign_id, supporter_campaigns.id),
        eq(campaign_approvals.request_id, request_id)
      )
    )
    .where(by_id(id));
  if (row?.approver) return { already: row.approver };
  return row?.declined.includes(request_id) ? "declined" : "withdrawn";
}

/** an ending discards what waited, which nobody withdrew or declined */
async function stale_answer(tx: Tx, row: Row, request_id: string) {
  const stale = await stale_request(tx, row.id, request_id);
  return row.ended_at && typeof stale === "string" ? "refused" : stale;
}

/** what an answered request was for, and the campaign's name after the answer:
 * declined changes leave the live one */
export interface IAnswered {
  kind: "campaign" | "changes";
  name: string;
}

export type TApproveResult =
  | IAnswered
  | TStaleRequest
  | "slug_taken"
  | "refused";

/** `statement` is the sentence the admin saw beside the button */
export async function sc_approve(input: {
  npo_id: number;
  id: string;
  request_id: string;
  admin: { id: string; name: string };
  statement: string;
}): Promise<TApproveResult> {
  const { npo_id, id, request_id, admin, statement } = input;
  try {
    return await db.transaction(async (tx): Promise<TApproveResult> => {
      const row = await lock(tx, id, by_npo(npo_id));
      if (!row) return "refused";
      if (row.request_id !== request_id) {
        return stale_answer(tx, row, request_id);
      }
      const page = row.page;
      if (!page || date_passed(page)) return "refused";
      const now = now_iso();
      const kind = row.state === "approved" ? "changes" : "campaign";

      if (kind === "changes") {
        if (!(await lock_live(tx, row))) return "refused";
        await tx
          .update(campaigns)
          .set({ ...columns_of(page), updated_at: next_updated_at() })
          .where(eq(campaigns.id, id));
      } else {
        await lock_npo(tx, npo_id);
        if (await campaign_slug_taken(npo_id, page.slug, id, tx)) {
          return "slug_taken";
        }
        await tx.insert(campaigns).values({
          ...columns_of(page),
          id,
          owner_npo_id: npo_id,
          creator_id: row.supporter_id,
          status: "live",
          published_at: now,
        });
        await tx
          .insert(campaign_members)
          .values({ campaign_id: id, npo_id, position: 0 });
      }
      await tx.insert(campaign_approvals).values({
        id: crypto.randomUUID(),
        campaign_id: id,
        npo_id,
        kind,
        approved_by: admin.id,
        approver_name: admin.name,
        approved_at: now,
        request_id,
        page,
        statement,
      });
      await set(tx, id, { ...no_request, state: "approved", page: null });
      return { kind, name: page.name };
    });
  } catch (err) {
    // the nonprofit's own campaign took the link after the check above
    if (is_unique_violation(err, "campaigns_owner_npo_slug_idx")) {
      return "slug_taken";
    }
    throw err;
  }
}

/** turns a request down: a page stays with its supporter as declined, changes
 * are discarded and the live page stays. a message over the cap is refused */
export async function sc_decline(input: {
  npo_id: number;
  id: string;
  request_id: string;
  message: string | null | undefined;
}): Promise<IAnswered | TStaleRequest | "refused"> {
  const { npo_id, id, request_id } = input;
  const message = safeParse(supporter_message, input.message);
  if (!message.success) return "refused";
  return db.transaction(async (tx) => {
    const row = await lock(tx, id, by_npo(npo_id));
    if (!row) return "refused";
    if (row.request_id !== request_id) return stale_answer(tx, row, request_id);
    const answer = { message: message.output, at: now_iso() };
    const declined_requests = [...row.declined_requests, request_id];
    if (row.state !== "approved") {
      await set(tx, id, {
        ...no_request,
        state: "declined",
        declined_requests,
        last_answer: { kind: "declined", ...answer },
      });
      return { kind: "campaign", name: row.page?.name ?? "" };
    }
    const campaign = await lock_live(tx, row);
    if (!campaign) return "refused";
    await set(tx, id, {
      ...no_request,
      page: null,
      declined_requests,
      last_answer: { kind: "changes_declined", ...answer },
    });
    return { kind: "changes", name: campaign.name };
  });
}

/** the supporter has read that their changes were declined. a declined page
 * keeps its answer until it is sent again */
export async function sc_dismiss_answer(
  supporter_id: string,
  id: string
): Promise<"ok" | "refused"> {
  return db.transaction(async (tx) => {
    const row = await lock(tx, id, by_supporter(supporter_id));
    if (row?.last_answer?.kind !== "changes_declined") return "refused";
    await set(tx, id, { last_answer: null });
    return "ok";
  });
}

async function end(
  id: string,
  owner: SQL,
  by: "npo" | "supporter",
  message: string | null
): Promise<{ name: string } | "refused"> {
  return db.transaction(async (tx) => {
    const row = await lock(tx, id, owner);
    if (row?.state !== "approved") return "refused";
    await lock_npo(tx, row.npo_id);
    const campaign = await lock_live(tx, row);
    if (!campaign) return "refused";
    await tx
      .update(campaigns)
      .set({ status: "ended", updated_at: next_updated_at() })
      .where(eq(campaigns.id, id));
    await tx
      .update(npos)
      .set({ featured_campaign_id: null })
      .where(and(eq(npos.id, row.npo_id), eq(npos.featured_campaign_id, id)));
    await set(tx, id, {
      ...no_request,
      page: null,
      last_answer: null,
      ended_at: now_iso(),
      ended_by: by,
      ended_message: message,
    });
    return { name: campaign.name };
  });
}

/** ends a live campaign for good; a message over the cap is refused */
export async function sc_end_by_npo(input: {
  npo_id: number;
  id: string;
  message: string | null | undefined;
}): Promise<{ name: string } | "refused"> {
  const message = safeParse(supporter_message, input.message);
  if (!message.success) return "refused";
  return end(input.id, by_npo(input.npo_id), "npo", message.output);
}

export const sc_end_by_supporter = (supporter_id: string, id: string) =>
  end(id, by_supporter(supporter_id), "supporter", null);

/** the nonprofit and the supporter are also the campaign's owner and creator,
 * so one read gives a consistent campaign beside its request */
const sc_query = () =>
  db
    .select({
      ...campaign_columns,
      is_supporter: sql<boolean>`true`,
      sc: supporter_campaigns,
      npo: {
        id: npos.id,
        name: npos.name,
        slug: npos.slug,
        logo: npos.logo,
        image: npos.image,
        fund_opt_in: npos.fund_opt_in,
        published: npos.published,
      },
      supporter: {
        name: campaign_columns.creator_name,
        first_name: user.first_name,
        email: user.email,
      },
    })
    .from(supporter_campaigns)
    .innerJoin(npos, eq(npos.id, supporter_campaigns.npo_id))
    .innerJoin(user, eq(user.id, supporter_campaigns.supporter_id))
    .leftJoin(campaigns, eq(campaigns.id, supporter_campaigns.id))
    .leftJoin(
      v_campaign_total_usd,
      eq(v_campaign_total_usd.campaign_id, campaigns.id)
    );

type QueryRow = Awaited<
  ReturnType<ReturnType<typeof sc_query>["where"]>
>[number];

export interface ISupporterCampaign {
  id: string;
  status: TSupporterCampaignStatus;
  /** the approved version once there is one, else the page as written */
  page: ISupporterPage;
  /** the version waiting to replace a live page */
  changes: ISupporterPage | null;
  request_id: string | null;
  sent_at: string | null;
  last_answer: ISupporterAnswer | null;
  ended: {
    at: string;
    by: "npo" | "supporter" | "date";
    message: string | null;
  } | null;
  /** the public campaign, from the first approval on */
  campaign: ICampaignRow | null;
  donors: number;
  npo: QueryRow["npo"];
  supporter: QueryRow["supporter"];
  created_at: string;
  updated_at: string;
}

function ended_of(
  sc: Row,
  campaign: Pick<ICampaignRow, "status" | "ends_at"> | null
): ISupporterCampaign["ended"] {
  if (sc.ended_at && sc.ended_by) {
    return { at: sc.ended_at, by: sc.ended_by, message: sc.ended_message };
  }
  if (campaign?.ends_at && !campaign_accepts(campaign, new Date())) {
    return { at: campaign.ends_at, by: "date", message: null };
  }
  return null;
}

function to_row(row: QueryRow, donors: number): ISupporterCampaign {
  const { sc, npo, supporter, campaign } = row;
  const ended = ended_of(sc, campaign);
  // an end date that passes leaves the row as it was, so what waited is
  // dropped here; an ending by hand cleared it
  const written = ended ? null : sc.page;
  const page = written && parse(supporter_page, written);
  const approved = campaign && page_of(campaign);
  const current = approved ?? page;
  if (!current) throw new Error(`supporter campaign ${sc.id} has no page`);
  return {
    id: sc.id,
    status:
      sc.state !== "approved"
        ? sc.state
        : ended
          ? "ended"
          : page
            ? "changes_waiting"
            : "live",
    page: current,
    changes: approved && page,
    request_id: ended ? null : sc.request_id,
    sent_at: ended ? null : sc.sent_at,
    last_answer: ended ? null : sc.last_answer,
    ended,
    campaign: campaign && present({ ...row, campaign }),
    donors,
    npo,
    supporter,
    created_at: sc.created_at,
    updated_at: sc.updated_at,
  };
}

async function load(where: SQL | undefined): Promise<ISupporterCampaign[]> {
  const rows = await sc_query()
    .where(where)
    .orderBy(desc(supporter_campaigns.created_at), supporter_campaigns.id);
  const donors = await campaign_donor_counts(
    rows.flatMap((r) => (r.campaign ? [r.campaign.id] : []))
  );
  return rows.map((r) => to_row(r, donors.get(r.sc.id) ?? 0));
}

export async function sc_get_for_supporter(
  supporter_id: string,
  id: string
): Promise<ISupporterCampaign | undefined> {
  const [row] = await load(and(by_id(id), by_supporter(supporter_id)));
  return row;
}

const LIST_ORDER: TSupporterCampaignStatus[] = [
  "declined",
  "draft",
  "waiting",
  "changes_waiting",
  "live",
  "ended",
];

/** what needs the supporter first, newest first within each status */
export async function sc_list_for_supporter(
  supporter_id: string
): Promise<ISupporterCampaign[]> {
  const rows = await load(by_supporter(supporter_id));
  return rows.sort(
    (a, b) => LIST_ORDER.indexOf(a.status) - LIST_ORDER.indexOf(b.status)
  );
}

/** the nonprofit's side of a campaign, without what was written to the supporter */
export type INpoSupporterCampaign = Omit<
  ISupporterCampaign,
  "last_answer" | "ended"
> & {
  ended: Pick<NonNullable<ISupporterCampaign["ended"]>, "at" | "by"> | null;
};

function for_npo(row: ISupporterCampaign): INpoSupporterCampaign {
  const { last_answer: _, ended, ...rest } = row;
  return { ...rest, ended: ended && { at: ended.at, by: ended.by } };
}

/** a page the nonprofit may not read: withdrawn, declined or never sent */
export interface IHiddenSupporterCampaign {
  status: "hidden";
  stale: TStaleRequest;
  supporter: { name: string };
}

/** `request_id` is the one the admin's link names. `stale` says what became of
 * it when it isn't the one waiting. without one it is null, or on a hidden page
 * whether the page is declined or withdrawn. once the campaign has ended it only
 * names who approved that request: the status says the rest */
export async function sc_get_for_npo(
  npo_id: number,
  id: string,
  request_id?: string
): Promise<
  | (INpoSupporterCampaign & { stale: TStaleRequest | null })
  | IHiddenSupporterCampaign
  | undefined
> {
  const [row] = await load(and(by_id(id), by_npo(npo_id)));
  if (!row) return undefined;
  if (row.status === "draft" || row.status === "declined") {
    const latest = row.status === "declined" ? "declined" : "withdrawn";
    return {
      status: "hidden",
      stale: request_id ? await stale_request(db, id, request_id) : latest,
      supporter: { name: row.supporter.name },
    };
  }
  const stale =
    request_id && request_id !== row.request_id
      ? await stale_request(db, id, request_id)
      : null;
  return {
    ...for_npo(row),
    stale: row.ended && typeof stale === "string" ? null : stale,
  };
}

/** every campaign sits in one list; a live one whose changes wait is under
 * `to_review` */
export async function sc_list_for_npo(npo_id: number): Promise<{
  to_review: INpoSupporterCampaign[];
  live: INpoSupporterCampaign[];
  ended: INpoSupporterCampaign[];
}> {
  const rows = (
    await load(
      and(
        by_npo(npo_id),
        inArray(supporter_campaigns.state, ["waiting", "approved"])
      )
    )
  ).map(for_npo);
  const newest = (
    keep: (r: INpoSupporterCampaign) => boolean,
    at: (r: INpoSupporterCampaign) => string | null | undefined
  ) =>
    rows
      .filter(keep)
      .sort((a, b) => Date.parse(at(b) ?? "") - Date.parse(at(a) ?? ""));
  return {
    to_review: newest(
      (r) => r.request_id !== null,
      (r) => r.sent_at
    ),
    live: newest(
      (r) => r.status === "live",
      (r) => r.campaign?.published_at
    ),
    ended: newest(
      (r) => r.status === "ended",
      (r) => r.ended?.at
    ),
  };
}

/** requests the nonprofit has yet to answer; as many as `to_review` holds */
export async function sc_waiting_count(npo_id: number): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(supporter_campaigns)
    .leftJoin(campaigns, eq(campaigns.id, supporter_campaigns.id))
    .where(
      and(
        by_npo(npo_id),
        isNotNull(supporter_campaigns.request_id),
        or(isNull(campaigns.ends_at), sql`${campaigns.ends_at} > now()`)
      )
    );
  return row?.n ?? 0;
}

export interface ISupporterCampaignPublic {
  supporter_name: string;
  ended_at: string | null;
  ended_by: "npo" | "supporter" | "date" | null;
}

/** what the public page adds for a supporter's campaign; undefined for the
 * nonprofit's own */
export async function sc_for_public(
  campaign_id: string
): Promise<ISupporterCampaignPublic | undefined> {
  const [row] = await db
    .select({
      sc: supporter_campaigns,
      campaign: { status: campaigns.status, ends_at: campaigns.ends_at },
      supporter_name: campaign_columns.creator_name,
    })
    .from(supporter_campaigns)
    .innerJoin(campaigns, eq(campaigns.id, supporter_campaigns.id))
    .innerJoin(user, eq(user.id, supporter_campaigns.supporter_id))
    .where(by_id(campaign_id));
  if (!row) return undefined;
  const ended = ended_of(row.sc, row.campaign);
  return {
    supporter_name: row.supporter_name,
    ended_at: ended?.at ?? null,
    ended_by: ended?.by ?? null,
  };
}

/** what an email about this campaign reads, whoever it is for: `request_id`
 * says whether the request it was queued for still waits */
export async function sc_notice_facts(
  id: string
): Promise<ISupporterCampaign | undefined> {
  const [row] = await load(by_id(id));
  return row;
}

export interface ISupporterNpo {
  id: number;
  name: string;
  slug: string | null;
  logo: string | null;
  city: string | null;
  state: string | null;
  /** takes new supporter campaigns */
  open: boolean;
}

const npo_open = sql<boolean>`(${npos.active} AND ${npos.published} AND ${fund_open()})`;

const npo_query = () => {
  // joined, since drizzle drops table names from the columns of a select
  // without joins and a subquery needs them to tell the two tables apart
  const place = db
    .select({ city: registrations.o_city, state: registrations.o_state })
    .from(registrations)
    .where(eq(registrations.status_approved_npo_id, npos.id))
    .orderBy(
      sql`${registrations.updated_at} DESC NULLS LAST`,
      desc(registrations.id)
    )
    .limit(1)
    .as("place");
  return db
    .select({
      id: npos.id,
      name: npos.name,
      slug: npos.slug,
      logo: npos.logo,
      city: sql<string | null>`nullif(btrim(${place.city}), '')`,
      state: sql<string | null>`nullif(btrim(${place.state}), '')`,
      open: npo_open.mapWith(Boolean),
    })
    .from(npos)
    .leftJoinLateral(place, sql`true`);
};

/** one nonprofit as the campaign form names it */
export async function sc_npo(id: number): Promise<ISupporterNpo | undefined> {
  const [row] = await npo_query().where(eq(npos.id, id));
  return row;
}

const NPO_CHOICES_PER_PAGE = 20;

export interface ISupporterNpoChoices {
  /** the ones the person administers, whether or not they take supporter
   * campaigns */
  own: ISupporterNpo[];
  /** a page of the others, only those that take supporter campaigns */
  items: ISupporterNpo[];
  page: number;
  pages: number;
  /** matches among the others, on every page */
  total: number;
}

/** the nonprofits a person can start a campaign for, by name */
export async function sc_npo_choices(input: {
  user_id: string;
  query: string;
  page: number;
}): Promise<ISupporterNpoChoices> {
  const q = input.query.trim().replace(/[\\%_]/g, "\\$&");
  const named = q ? sql`${npos.name} ILIKE ${`%${q}%`}` : undefined;
  // names that begin with the query first
  const order = [
    ...(q ? [desc(sql`${npos.name} ILIKE ${`${q}%`}`)] : []),
    sql`lower(${npos.name})`,
    npos.id,
  ];
  const mine = (await reachable_npos(db, input.user_id)).map((r) => r.npo_id);
  const others = and(
    npo_open,
    named,
    mine.length > 0 ? notInArray(npos.id, mine) : undefined
  );
  // picked before a place is looked up: each lookup reads every application
  const on_page = db
    .select({ id: npos.id })
    .from(npos)
    .where(others)
    .orderBy(...order)
    .limit(NPO_CHOICES_PER_PAGE)
    .offset((input.page - 1) * NPO_CHOICES_PER_PAGE);
  const [own, items, [found]] = await Promise.all([
    mine.length > 0
      ? npo_query()
          .where(and(inArray(npos.id, mine), npos.active, named))
          .orderBy(...order)
      : [],
    npo_query()
      .where(inArray(npos.id, on_page))
      .orderBy(...order),
    db.select({ n: count() }).from(npos).where(others),
  ]);
  const total = found?.n ?? 0;
  return {
    own,
    items,
    page: input.page,
    pages: Math.ceil(total / NPO_CHOICES_PER_PAGE),
    total,
  };
}

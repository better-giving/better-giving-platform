import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type {
  IFund,
  IFundItem,
  IFundItemsPage,
  IFundsPageOpts,
} from "@/campaign/interfaces";
import type {
  IFundsNpoMemberOfSearchObj,
  IFundsSearchObj,
  IFundUpdate,
} from "@/campaign/schema";
import { to_text } from "@/helpers/portable-text";
import type { IPageKeyed } from "@/types/api";
import { db } from "../db";
import { user } from "../schema/auth";
import { campaigns, supporter_campaigns } from "../schema/campaign";
import { fund_members, funds } from "../schema/fund";
import { npos } from "../schema/npo";
import { v_donation_total_usd } from "../schema/views";
import { from_target, to_target } from "./fmt";
import { type DbOrTx, decode_date_cursor, encode_date_cursor } from "./helpers";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// a select spreading these joins `user` and left-joins `v_donation_total_usd`
const joined_cols = {
  creator_name: sql<string>`${user.first_name} || ' ' || ${user.last_name}`,
  // sql<T> alone skips the column's decoder, and numeric arrives as text
  donation_total_usd: sql`COALESCE(${v_donation_total_usd.total}, 0)`.mapWith(
    v_donation_total_usd.total
  ),
};

const fund_with_joined = { ...getTableColumns(funds), ...joined_cols };

type FundRow = Awaited<ReturnType<typeof fund_query>>[number];

// consumers use this type directly — no IFund cast needed
export type IFundRow = Omit<FundRow, "target_number" | "target_smart"> & {
  target: ReturnType<typeof to_target>;
  members: number[];
};

// target_number + target_smart → single target field; hydrate members from junction
function row_to_fund(r: FundRow, members: number[]): IFundRow {
  const { target_number, target_smart, ...rest } = r;
  return { ...rest, target: to_target(target_number, target_smart), members };
}

function fund_query() {
  return db
    .select(fund_with_joined)
    .from(funds)
    .innerJoin(user, eq(user.id, funds.creator_id))
    .leftJoin(v_donation_total_usd, eq(v_donation_total_usd.fund_id, funds.id));
}

async function hydrate_members(fund_id: string): Promise<number[]> {
  const rows = await db
    .select({ npo_id: fund_members.npo_id })
    .from(fund_members)
    .where(eq(fund_members.fund_id, fund_id))
    .orderBy(fund_members.position);
  return rows.map((r) => r.npo_id);
}

export async function fund_get(id: string): Promise<IFundRow | undefined> {
  const [row] = await fund_query().where(eq(funds.id, id));
  if (!row) return;
  const members = await hydrate_members(id);
  return row_to_fund(row, members);
}

export async function fund_by_slug(
  slug: string
): Promise<IFundRow | undefined> {
  const [row] = await fund_query().where(eq(funds.slug, slug));
  if (!row) return;
  const members = await hydrate_members(row.id);
  return row_to_fund(row, members);
}

// resolve by uuid or slug
export async function fund_get_or_slug(
  id: string
): Promise<IFundRow | undefined> {
  if (UUID_RE.test(id)) return fund_get(id);
  return fund_by_slug(id);
}

export async function funds_batch_get(ids: string[]): Promise<IFundRow[]> {
  if (ids.length === 0) return [];
  const rows = await fund_query().where(inArray(funds.id, ids));
  // batch-fetch all members for these funds
  const all_members = await db
    .select({ fund_id: fund_members.fund_id, npo_id: fund_members.npo_id })
    .from(fund_members)
    .where(inArray(fund_members.fund_id, ids))
    .orderBy(fund_members.fund_id, fund_members.position);
  const members_by_fund = new Map<string, number[]>();
  for (const m of all_members) {
    const arr = members_by_fund.get(m.fund_id) ?? [];
    arr.push(m.npo_id);
    members_by_fund.set(m.fund_id, arr);
  }
  return rows.map((r) => row_to_fund(r, members_by_fund.get(r.id) ?? []));
}

const fund_list_cols = {
  id: funds.id,
  name: funds.name,
  creator_id: funds.creator_id,
  created_at: funds.created_at,
};

export type IFundListItem = Pick<
  typeof funds.$inferSelect,
  keyof typeof fund_list_cols
>;

export async function funds_list(
  opts: IFundsPageOpts = {}
): Promise<IPageKeyed<IFundListItem>> {
  const limit = opts.limit ?? 10;
  const cursor = decode_date_cursor(opts.next);

  const q = db
    .select(fund_list_cols)
    .from(funds)
    .orderBy(desc(funds.created_at))
    .limit(limit + 1);

  const rows = cursor
    ? await q.where(sql`${funds.created_at} < ${cursor}`)
    : await q;

  const has_more = rows.length > limit;
  const items = has_more ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];

  return {
    items,
    next:
      has_more && last?.created_at
        ? encode_date_cursor(last.created_at)
        : undefined,
  };
}

export async function fund_put(tx: DbOrTx, data: IFund) {
  const { target, members, ...rest } = data;
  await tx.insert(funds).values({
    ...rest,
    description_v2: to_text(rest.description_pt),
    ...from_target(target),
  });
  if (members.length > 0) {
    await tx
      .insert(fund_members)
      .values(
        members.map((npo_id, i) => ({ fund_id: data.id, npo_id, position: i }))
      );
  }
}

// no lookup sync needed — UNIQUE constraint on slug
export async function fund_update(
  id: string,
  update: IFundUpdate
): Promise<Record<string, unknown>> {
  const { target, description_pt, ...rest } = update;
  const desc_cols = description_pt
    ? {
        description_pt,
        description_v2: to_text(description_pt),
      }
    : {};
  const [row] = await db
    .update(funds)
    .set({
      ...rest,
      ...desc_cols,
      ...(target !== undefined ? from_target(target) : {}),
    })
    .where(eq(funds.id, id))
    .returning();
  return (row as Record<string, unknown>) ?? {};
}

export async function fund_close(id: string) {
  await db.update(funds).set({ active: false }).where(eq(funds.id, id));
}

// CASCADE handles fund_memberships cleanup
export async function fund_delete(id: string) {
  // the same lock order as a leave (`fund_member_remove`): the nonprofits
  // that feature this campaign first, then the campaign. a bare delete locks
  // the campaign first and reaches those nonprofits through the featured-fund
  // key, so one racing a leave would take the two locks the other way round
  await db.transaction(async (tx) => {
    await tx
      .select({ id: npos.id })
      .from(npos)
      .where(eq(npos.featured_fund_id, id))
      .for("no key update");
    await tx.delete(funds).where(eq(funds.id, id));
  });
}

const HITS_PER_PAGE = 25;
const MAX_EXP_UNIX = Math.floor(
  new Date("9999-12-31T23:59:59Z").getTime() / 1000
);

function to_fund_item(r: {
  target_number: number | null;
  target_smart: boolean | null;
  expiration: string | null;
  donation_total_usd: number;
  total?: number;
  [k: string]: unknown;
}): IFundItem {
  const { target_number, target_smart, total: _, expiration, ...rest } = r;
  return {
    ...rest,
    target: to_target(target_number, target_smart),
    expiration: expiration
      ? Math.floor(new Date(expiration).getTime() / 1000)
      : MAX_EXP_UNIX,
    donation_total_usd: Math.round(r.donation_total_usd),
  } as IFundItem;
}

const fund_select = {
  id: funds.id,
  name: funds.name,
  description_pt: funds.description_pt,
  logo: funds.logo,
  banner: funds.banner,
  published: funds.published,
  active: funds.active,
  npo_owner: funds.npo_owner,
  target_number: funds.target_number,
  target_smart: funds.target_smart,
  creator_id: funds.creator_id,
  expiration: funds.expiration,
  ...joined_cols,
};

// open through the end of its end date (the utc date of `expiration`) in
// utc−12, i.e. while NOW() < that date + 36h. same instant as `fund_is_open`.
// written as the equivalent bound "end date >= today in utc−12", so the
// column stays bare and the session time zone never enters.
const fund_is_open_sql = sql`(${funds.expiration} IS NULL OR ${funds.expiration} >= (date_trunc('day', (NOW() AT TIME ZONE 'UTC') - interval '12 hours') AT TIME ZONE 'UTC'))`;

// pg_trgm fuzzy search
export async function fund_search(
  params: IFundsSearchObj
): Promise<IFundItemsPage> {
  const { query: q, page = 1 } = params;

  const conditions: SQL[] = [
    eq(funds.active, true),
    eq(funds.published, true),
    fund_is_open_sql,
  ];

  if (q) {
    conditions.push(
      or(
        sql`similarity(${funds.name}, ${q}) > 0.1`,
        sql`similarity(COALESCE(${funds.description_v2}, ''), ${q}) > 0.1`,
        sql`similarity(${user.first_name} || ' ' || ${user.last_name}, ${q}) > 0.1`
      )!
    );
  }

  const rank = q
    ? sql<number>`GREATEST(
        similarity(${funds.name}, ${q}) * 3,
        similarity(COALESCE(${funds.description_v2}, ''), ${q}) * 2,
        similarity(${user.first_name} || ' ' || ${user.last_name}, ${q})
      )`
    : null;

  const rows = await db
    .select({
      ...fund_select,
      total: sql`COUNT(*) OVER()`.mapWith(Number),
    })
    .from(funds)
    .innerJoin(user, eq(user.id, funds.creator_id))
    .leftJoin(v_donation_total_usd, eq(v_donation_total_usd.fund_id, funds.id))
    .where(and(...conditions))
    .orderBy(rank ? desc(rank) : asc(funds.name))
    .limit(HITS_PER_PAGE)
    .offset((page - 1) * HITS_PER_PAGE);

  const total = rows[0]?.total ?? 0;

  return {
    items: rows.map(to_fund_item),
    page,
    pages: Math.max(1, Math.ceil(total / HITS_PER_PAGE)),
  };
}

export async function fund_npo_memberof(
  endow_id: number,
  params: IFundsNpoMemberOfSearchObj
): Promise<IFundItem[]> {
  // subquery: funds where endow_id is a member
  const is_member = sql`EXISTS (SELECT 1 FROM ${fund_members} WHERE ${fund_members.fund_id} = ${funds.id} AND ${fund_members.npo_id} = ${endow_id})`;

  const conditions: SQL[] =
    params.creator === "ours"
      ? [eq(funds.npo_owner, endow_id)]
      : params.creator === "others"
        ? [
            or(ne(funds.npo_owner, endow_id), isNull(funds.npo_owner))!,
            is_member,
          ]
        : [or(eq(funds.npo_owner, endow_id), is_member)!];

  if (params.published) {
    conditions.push(
      eq(funds.published, true),
      eq(funds.active, true),
      fund_is_open_sql
    );
  }

  if (params.exclude_folded) {
    // a folded fund whose page and editor redirect to its campaign lives on as
    // that campaign; drop it here so it is not listed twice. a multi-beneficiary
    // fold keeps the fund flow and fund editor (see `folded_campaign_public`),
    // so it stays listed, as does an unfolded org fund
    conditions.push(
      sql`NOT (EXISTS (SELECT 1 FROM ${campaigns} WHERE ${campaigns.legacy_fund_id} = ${funds.id}) AND (SELECT count(*) FROM ${fund_members} WHERE ${fund_members.fund_id} = ${funds.id}) <= 1)`
    );
  }

  const rows = await db
    .select(fund_select)
    .from(funds)
    .innerJoin(user, eq(user.id, funds.creator_id))
    .leftJoin(v_donation_total_usd, eq(v_donation_total_usd.fund_id, funds.id))
    .where(and(...conditions))
    .orderBy(desc(funds.created_at));

  return rows.map(to_fund_item);
}

export async function fund_member_remove(fund_id: string, npo_id: number) {
  const [fund] = await db.select().from(funds).where(eq(funds.id, fund_id));
  if (!fund) return;

  // one transaction: leaving never keeps a star on the campaign it left
  const left_now = await db.transaction(async (tx) => {
    // `no key update`, here and in a star and a delete: these still wait on one
    // another, but a donation or membership insert's foreign-key check (key
    // share) does not wait on them. none of the three writes a unique column
    //
    // the nonprofit's row first, always: a star racing this leave waits on it
    await tx
      .select({ id: npos.id })
      .from(npos)
      .where(eq(npos.id, npo_id))
      .for("no key update");
    // then the fund's, so two members leaving at once take turns and the last
    // one to go is the one that sees an empty member list
    await tx
      .select({ id: funds.id })
      .from(funds)
      .where(eq(funds.id, fund_id))
      .for("no key update");
    const removed = await tx
      .delete(fund_members)
      .where(
        and(eq(fund_members.fund_id, fund_id), eq(fund_members.npo_id, npo_id))
      )
      .returning({ npo_id: fund_members.npo_id });
    // a repeated leave finds nothing to remove: the first one already did it all
    if (removed.length === 0) return false;
    await tx
      .update(npos)
      .set({ featured_fund_id: null })
      .where(and(eq(npos.id, npo_id), eq(npos.featured_fund_id, fund_id)));
    const left = await tx
      .select({ npo_id: fund_members.npo_id })
      .from(fund_members)
      .where(eq(fund_members.fund_id, fund_id))
      .limit(1);
    if (left.length === 0) {
      await tx
        .update(funds)
        .set({ active: false })
        .where(eq(funds.id, fund_id));
    }
    return true;
  });
  if (!left_now) return;

  return {
    fund_id,
    creator_id: fund.creator_id,
    creator_name: fund.name,
    npo_id,
  };
}

/**
 * sets the nonprofit's featured campaign: `on` features `fund_id` (only while
 * the nonprofit is a member of it), moving the star off any other, so there is
 * one per nonprofit; off clears it when it is `fund_id`. the state is the
 * request's, never a flip, so a repeated post lands the same. returns the
 * featured fund after the change, null when none
 */
export async function npo_set_featured_fund(
  npo_id: number,
  fund_id: string,
  on: boolean
): Promise<string | null> {
  // the nonprofit's row is locked first, as a leave locks it, so a star racing
  // a leave reads the membership after the leave has committed
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ featured: npos.featured_fund_id })
      .from(npos)
      .where(eq(npos.id, npo_id))
      .for("no key update");
    if (!row) return null;
    let next = row.featured;
    if (on) {
      // the campaign is locked after the nonprofit, the order a leave and a
      // delete use, so a delete cannot land between the membership read and
      // the update; a campaign already gone leaves the stored star as it is
      const [live] = await tx
        .select({ id: funds.id })
        .from(funds)
        .where(eq(funds.id, fund_id))
        .for("no key update");
      const [member] = live
        ? await tx
            .select({ npo_id: fund_members.npo_id })
            .from(fund_members)
            .where(
              and(
                eq(fund_members.fund_id, fund_id),
                eq(fund_members.npo_id, npo_id)
              )
            )
        : [];
      if (member) next = fund_id;
    } else if (row.featured === fund_id) {
      next = null;
    }
    if (next !== row.featured) {
      await tx
        .update(npos)
        .set({
          featured_fund_id: next,
          ...(next ? { featured_campaign_id: null } : {}),
        })
        .where(eq(npos.id, npo_id));
    }
    return next;
  });
}

/**
 * `npo_set_featured_fund` for a supporter campaign with its own page: `on`
 * features it only while it is live, moving the star off any other. returns the
 * featured supporter campaign after the change, null when none
 */
export async function npo_set_featured_campaign(
  npo_id: number,
  campaign_id: string,
  on: boolean
): Promise<string | null> {
  // ending a campaign by hand clears the star under the same lock, so a star
  // racing it reads the campaign after it has ended
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ featured: npos.featured_campaign_id })
      .from(npos)
      .where(eq(npos.id, npo_id))
      .for("no key update");
    if (!row) return null;
    let next = row.featured;
    if (on) {
      const [live] = await tx
        .select({ id: campaigns.id })
        .from(campaigns)
        .innerJoin(
          supporter_campaigns,
          eq(supporter_campaigns.id, campaigns.id)
        )
        .where(
          and(
            eq(campaigns.id, campaign_id),
            eq(campaigns.owner_npo_id, npo_id),
            eq(campaigns.status, "live"),
            or(isNull(campaigns.ends_at), gt(campaigns.ends_at, sql`now()`))
          )
        );
      if (live) next = live.id;
    } else if (row.featured === campaign_id) {
      next = null;
    }
    if (next !== row.featured) {
      await tx
        .update(npos)
        .set({
          featured_campaign_id: next,
          ...(next ? { featured_fund_id: null } : {}),
        })
        .where(eq(npos.id, npo_id));
    }
    return next;
  });
}

/** get member npo_ids for a fund */
export async function fund_members_get(fund_id: string): Promise<number[]> {
  const rows = await db
    .select({ npo_id: fund_members.npo_id })
    .from(fund_members)
    .where(eq(fund_members.fund_id, fund_id))
    .orderBy(fund_members.position);
  return rows.map((r) => r.npo_id);
}

/** check if npo is member of fund */
export async function fund_has_member(
  fund_id: string,
  npo_id: number
): Promise<boolean> {
  const [row] = await db
    .select({ npo_id: fund_members.npo_id })
    .from(fund_members)
    .where(
      and(eq(fund_members.fund_id, fund_id), eq(fund_members.npo_id, npo_id))
    );
  return !!row;
}

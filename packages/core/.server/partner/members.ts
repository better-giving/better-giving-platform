import { eq, sql } from "drizzle-orm";
import * as v from "valibot";
import type { DbOrTx } from "../pg/queries/helpers";
import { partner_members } from "../pg/schema/partner";

/** a hosted nonprofit's team is a handful of people; this is a ceiling, not a plan */
export const MAX_MEMBERS = 500;

/** the one permission today. a member carries a set of names, so a later
 * permission is a new name here and a new field in the body, not a new table */
export const MONEY = "money";

/** a member's email as the list stores it: trimmed and lower-cased */
export const MemberEmail = v.pipe(
  v.string(),
  v.trim(),
  v.toLowerCase(),
  v.maxLength(254),
  v.rfcEmail()
);

export const MembersBody = v.strictObject({
  version: v.pipe(
    v.number(),
    v.integer(),
    v.minValue(0),
    v.maxValue(2 ** 31 - 1)
  ),
  members: v.pipe(
    v.array(v.strictObject({ email: MemberEmail, money: v.boolean() })),
    v.maxLength(MAX_MEMBERS)
  ),
});

export interface IMember {
  email: string;
  money: boolean;
}

/** stores the list, trimmed, lower-cased and de-duplicated (a repeated email
 * keeps its first entry), when `version` is higher than the one kept; an older
 * or equal one changes nothing. one statement, so two racing puts keep the
 * higher */
export async function put_members(
  db: DbOrTx,
  npo_id: number,
  version: number,
  members: IMember[]
): Promise<void> {
  // here, not only in MembersBody: a reader of the list compares lower-cased
  const seen = new Map<string, IMember>();
  for (const m of members) {
    const email = m.email.trim().toLowerCase();
    if (!seen.has(email)) seen.set(email, { email, money: m.money });
  }
  const unique = [...seen.values()];
  const emails = unique.map((m) => m.email);
  const rows = unique.map((m) => ({
    email: m.email,
    permissions: m.money ? [MONEY] : [],
  }));
  await db
    .insert(partner_members)
    .values({ npo_id, version, emails, members: rows })
    .onConflictDoUpdate({
      target: partner_members.npo_id,
      set: { version, emails, members: rows, updated_at: sql`now()` },
      setWhere: sql`${partner_members.version} < ${version}`,
    });
}

/** the emails the site last listed for a nonprofit, lower-cased; none if it
 * never listed any. money access or not */
export async function members_of(
  db: DbOrTx,
  npo_id: number
): Promise<string[]> {
  const [row] = await db
    .select({ emails: partner_members.emails })
    .from(partner_members)
    .where(eq(partner_members.npo_id, npo_id));
  return row?.emails ?? [];
}

/** the site's list with each person's money access; null when the site has
 * not sent one */
export async function member_list(
  db: DbOrTx,
  npo_id: number
): Promise<IMember[] | null> {
  const [row] = await db
    .select({ members: partner_members.members })
    .from(partner_members)
    .where(eq(partner_members.npo_id, npo_id));
  if (!row) return null;
  return row.members.map((m) => ({
    email: m.email,
    money: m.permissions.includes(MONEY),
  }));
}

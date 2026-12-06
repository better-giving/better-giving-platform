import { eq, sql } from "drizzle-orm";
import * as v from "valibot";
import type { DbOrTx } from "../pg/queries/helpers";
import { partner_members } from "../pg/schema/partner";

/** a hosted nonprofit's team is a handful of people; this is a ceiling, not a plan */
export const MAX_MEMBERS = 500;

const Email = v.pipe(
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
    v.array(v.strictObject({ email: Email })),
    v.maxLength(MAX_MEMBERS)
  ),
});

/** stores the list, trimmed, lower-cased and de-duplicated, when `version` is
 * higher than the one kept; an older or equal one changes nothing. one
 * statement, so two racing puts keep the higher */
export async function put_members(
  db: DbOrTx,
  npo_id: number,
  version: number,
  emails: string[]
): Promise<void> {
  // here, not only in MembersBody: a reader of members_of compares lower-cased
  const unique = [...new Set(emails.map((e) => e.trim().toLowerCase()))];
  await db
    .insert(partner_members)
    .values({ npo_id, version, emails: unique })
    .onConflictDoUpdate({
      target: partner_members.npo_id,
      set: { version, emails: unique, updated_at: sql`now()` },
      setWhere: sql`${partner_members.version} < ${version}`,
    });
}

/** the emails the site last listed for a nonprofit, lower-cased; none if it never listed any */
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

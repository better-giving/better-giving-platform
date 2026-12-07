import { type AnyColumn, and, eq, or, type SQL, sql } from "drizzle-orm";
import { user } from "../schema/auth";
import { hosted_sites } from "../schema/hosted-sites";
import { partner_members } from "../schema/partner";
import { user_npo_memberships } from "../schema/user";
import type { DbOrTx } from "./helpers";

/** the one rule for which nonprofits a person (not platform staff, whose
 * `role: admin` is the caller's check) can open the admin of.
 *
 * - a nonprofit with no hosted site, or a hosted one whose site has not yet
 *   sent its member list: a membership row decides.
 * - a hosted nonprofit once its list is stored: the list alone decides, even
 *   an empty one. the person's email, read from their user row on every call
 *   so a removal takes effect on the next request, must be on it, and must be
 *   verified; a membership row counts for nothing there.
 *
 * the list belongs to a site Platform provisioned, so a list for a nonprofit
 * with no `hosted_sites` row (a partner's key can put one) is never read.
 *
 * everything below is built from `user_opens`, so a caller that asks in SQL
 * (who the admins of a nonprofit are) and one that asks per person agree. */

/** true when the row of `user` this runs against can open nonprofit `npo_id`
 * (a number, or a column of the surrounding query). the subqueries carry
 * their own aliases, so `npo_id` may be a column of `partner_members` or
 * `user_npo_memberships` in the query it sits in */
export const user_opens = (npo_id: SQL | AnyColumn | number) =>
  sql<boolean>`(case
    when exists (
      select 1 from partner_members pm_a
      join hosted_sites hs_a on hs_a.npo_id = pm_a.npo_id
      where pm_a.npo_id = ${npo_id}
    )
    then (${user.emailVerified} and exists (
      select 1 from partner_members pm_b
      where pm_b.npo_id = ${npo_id} and lower(${user.email}) = any(pm_b.emails)
    ))
    else exists (
      select 1 from user_npo_memberships m_a
      where m_a.user_id = ${user.id} and m_a.npo_id = ${npo_id}
    )
  end)`;

interface IReachable {
  npo_id: number;
  alert_banking: boolean;
  alert_donation: boolean;
}

/** every nonprofit the person can open, with the alert choices of their
 * membership row (a person reaching one only by its list has made none) */
export async function reachable_npos(
  db: DbOrTx,
  user_id: string
): Promise<IReachable[]> {
  const held = await db
    .select({
      npo_id: user_npo_memberships.npo_id,
      alert_banking: user_npo_memberships.alert_banking,
      alert_donation: user_npo_memberships.alert_donation,
    })
    .from(user_npo_memberships)
    .innerJoin(user, eq(user.id, user_npo_memberships.user_id))
    .where(
      and(
        eq(user_npo_memberships.user_id, user_id),
        user_opens(user_npo_memberships.npo_id)
      )
    );
  const listed = await db
    .select({ npo_id: partner_members.npo_id })
    .from(partner_members)
    .innerJoin(hosted_sites, eq(hosted_sites.npo_id, partner_members.npo_id))
    .innerJoin(user, eq(user.id, user_id))
    .where(
      and(
        user_opens(partner_members.npo_id),
        sql`not exists (
          select 1 from user_npo_memberships m_b
          where m_b.user_id = ${user.id} and m_b.npo_id = ${partner_members.npo_id}
        )`
      )
    );
  return [
    ...held,
    ...listed.map((r) => ({
      npo_id: r.npo_id,
      alert_banking: false,
      alert_donation: false,
    })),
  ];
}

/** whether the person can open the nonprofit's admin */
export async function user_reaches_npo(
  db: DbOrTx,
  user_id: string,
  npo_id: number
): Promise<boolean> {
  return user_reaches_any(db, user_id, [npo_id]);
}

/** whether the person can open any of the nonprofits' admin */
export async function user_reaches_any(
  db: DbOrTx,
  user_id: string,
  npo_ids: number[]
): Promise<boolean> {
  if (npo_ids.length === 0) return false;
  const [row] = await db
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.id, user_id), or(...npo_ids.map(user_opens))))
    .limit(1);
  return row !== undefined;
}

/** whether the person is on the stored list of a hosted nonprofit's site, the
 * only way a row they hold can mean nothing and their access still stand */
export async function user_listed_on(
  db: DbOrTx,
  user_id: string,
  npo_id: number
): Promise<boolean> {
  const [row] = await db
    .select({ id: user.id })
    .from(user)
    .innerJoin(partner_members, eq(partner_members.npo_id, npo_id))
    .innerJoin(hosted_sites, eq(hosted_sites.npo_id, npo_id))
    .where(and(eq(user.id, user_id), user_opens(npo_id)))
    .limit(1);
  return row !== undefined;
}

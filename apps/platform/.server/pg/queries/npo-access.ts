import { type AnyColumn, and, eq, or, type SQL, sql } from "drizzle-orm";
import { user } from "../schema/auth";
import { user_npo_memberships } from "../schema/user";
import type { DbOrTx } from "./helpers";

/** the one rule for which nonprofits a person (not platform staff, whose
 * `role: admin` is the caller's check) can open the admin of: a membership
 * row decides.
 *
 * everything below reads the same membership rows, so a caller that asks in
 * SQL and one that asks per person agree. */

/** true when the row of `user` this runs against can open nonprofit `npo_id`
 * (a number, or a column of the surrounding query). the subquery carries its
 * own alias, so `npo_id` may be a column of `user_npo_memberships` in the
 * query it sits in */
export const user_opens = (npo_id: SQL | AnyColumn | number) =>
  sql<boolean>`exists (
    select 1 from user_npo_memberships m_a
    where m_a.user_id = ${user.id} and m_a.npo_id = ${npo_id}
  )`;

/** every nonprofit the person can open */
export async function reachable_npos(
  db: DbOrTx,
  user_id: string
): Promise<{ npo_id: number }[]> {
  return db
    .select({ npo_id: user_npo_memberships.npo_id })
    .from(user_npo_memberships)
    .where(eq(user_npo_memberships.user_id, user_id));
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

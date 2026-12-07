import { and, eq, inArray, or, sql } from "drizzle-orm";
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
 * - a hosted nonprofit once its list is stored: the list alone decides. the
 *   person's email, read from their user row on every call so a removal takes
 *   effect on the next request, must be on it, and must be verified; a
 *   membership row counts for nothing there.
 *
 * the list belongs to a site Platform provisioned, so a list for a nonprofit
 * with no `hosted_sites` row (a partner's key can put one) is never read. */

interface IMembership {
  npo_id: number;
  alert_banking: boolean;
  alert_donation: boolean;
}

/** per nonprofit the person has a membership row for or is listed on, whose
 * hosted site has a stored list: whether the list names them */
async function listed_on(
  db: DbOrTx,
  user_id: string,
  npo_ids: number[],
  /** also those the person is listed on though they hold no row */
  elsewhere = true
): Promise<Map<number, boolean>> {
  const on_list = sql<boolean>`${user.emailVerified} and lower(${user.email}) = any(${partner_members.emails})`;
  const rows = await db
    .select({ npo_id: partner_members.npo_id, listed: on_list })
    .from(partner_members)
    .innerJoin(hosted_sites, eq(hosted_sites.npo_id, partner_members.npo_id))
    .innerJoin(user, eq(user.id, user_id))
    .where(
      elsewhere
        ? or(on_list, inArray(partner_members.npo_id, npo_ids))
        : inArray(partner_members.npo_id, npo_ids)
    );
  return new Map(rows.map((r) => [r.npo_id, r.listed]));
}

/** every nonprofit the person can open, with the alert choices of their
 * membership row (a person reaching one only by its list has made none) */
export async function reachable_npos(
  db: DbOrTx,
  user_id: string
): Promise<IMembership[]> {
  const rows: IMembership[] = await db
    .select({
      npo_id: user_npo_memberships.npo_id,
      alert_banking: user_npo_memberships.alert_banking,
      alert_donation: user_npo_memberships.alert_donation,
    })
    .from(user_npo_memberships)
    .where(eq(user_npo_memberships.user_id, user_id));
  const ruled = await listed_on(
    db,
    user_id,
    rows.map((r) => r.npo_id)
  );
  const out = rows.filter((r) => ruled.get(r.npo_id) ?? !ruled.has(r.npo_id));
  const held = new Set(rows.map((r) => r.npo_id));
  for (const [npo_id, listed] of ruled) {
    if (listed && !held.has(npo_id)) {
      out.push({ npo_id, alert_banking: false, alert_donation: false });
    }
  }
  return out;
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
  const held = await db
    .select({ npo_id: user_npo_memberships.npo_id })
    .from(user_npo_memberships)
    .where(
      and(
        eq(user_npo_memberships.user_id, user_id),
        inArray(user_npo_memberships.npo_id, npo_ids)
      )
    );
  const ruled = await listed_on(db, user_id, npo_ids, false);
  for (const listed of ruled.values()) if (listed) return true;
  return held.some((r) => !ruled.has(r.npo_id));
}

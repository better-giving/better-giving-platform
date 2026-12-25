import {
  type AnyColumn,
  and,
  eq,
  isNotNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { user } from "../schema/auth";
import { hosted_sites } from "../schema/hosted-sites";
import { partner_members } from "../schema/partner";
import { registrations } from "../schema/registration";
import { user_npo_memberships } from "../schema/user";
import type { DbOrTx } from "./helpers";

/** the one rule for which nonprofits a person (not platform staff, whose
 * `role: admin` is the caller's check) can reach. reaching one is not seeing
 * its admin pages here: once its site has opened (`opened_site_label`), those
 * send its people to the site.
 *
 * - a nonprofit with no hosted site, or a hosted one whose site has not yet
 *   sent its member list: a membership row decides.
 * - a hosted nonprofit once its list is stored: the list alone decides, even
 *   an empty one. the person's email, read from their user row on every call
 *   so a removal takes effect on the next request, must be on it with money
 *   access, and must be verified; a membership row counts for nothing there.
 * - a nonprofit accepted with a hosted site that has not been ready yet: nobody
 *   opens it, whoever is a member or listed. its applicant still sees the
 *   application in review.
 *
 * the list belongs to a site Platform provisioned, so a list for a nonprofit
 * with no `hosted_sites` row (a partner's key can put one) is never read.
 *
 * every per-person check below is built from `user_opens`, so they agree. who
 * gets a nonprofit's mail is `npo_admins`' own query (`./user`), which still
 * names the members of one nobody can open yet. */

/** accepted, but its site has not been ready yet. `opened_at` is never cleared,
 * so a site that fails later does not shut its nonprofit again */
const held_shut = (npo_id: SQL | AnyColumn | number) =>
  sql<boolean>`exists (
      select 1 from hosted_sites hs_h
      where hs_h.npo_id = ${npo_id}
        and hs_h.from_application and hs_h.opened_at is null
    )`;

/** the one condition for "this nonprofit's admin is governed by its site's
 * stored list": it has a hosted-site row and the site has sent a list,
 * whatever state the site is in (paused, failed or being repaired included) */
const list_governed = (npo_id: SQL | AnyColumn | number) =>
  sql<boolean>`exists (
      select 1 from partner_members pm_a
      join hosted_sites hs_a on hs_a.npo_id = pm_a.npo_id
      where pm_a.npo_id = ${npo_id}
    )`;

/** true when the row of `user` this runs against can open nonprofit `npo_id`
 * (a number, or a column of the surrounding query). the subqueries carry
 * their own aliases, so `npo_id` may be a column of `partner_members` or
 * `user_npo_memberships` in the query it sits in */
export const user_opens = (npo_id: SQL | AnyColumn | number) =>
  sql<boolean>`(case
    when ${held_shut(npo_id)} then false
    when ${list_governed(npo_id)}
    then (${user.emailVerified} and exists (
      select 1 from partner_members pm_b, jsonb_array_elements(pm_b.members) mem_b
      where pm_b.npo_id = ${npo_id}
        and lower(mem_b->>'email') = lower(${user.email})
        and mem_b->'permissions' @> '["money"]'::jsonb
    ))
    else exists (
      select 1 from user_npo_memberships m_a
      where m_a.user_id = ${user.id} and m_a.npo_id = ${npo_id}
    )
  end)`;

/** the label of the nonprofit's hosted site once it has opened (been ready at
 * least once), else null. from then on the site is where its people manage it:
 * `opened_at` is never cleared, so a site paused or being repaired later still
 * answers, and its admin on Platform stays closed to them */
export async function opened_site_label(
  db: DbOrTx,
  npo_id: number
): Promise<string | null> {
  const [row] = await db
    .select({ label: hosted_sites.label })
    .from(hosted_sites)
    .where(
      and(eq(hosted_sites.npo_id, npo_id), isNotNull(hosted_sites.opened_at))
    )
    .limit(1);
  return row?.label ?? null;
}

/** the applicant's own application for a nonprofit that is accepted but held
 * shut until its site is ready. null for anyone else, and once it opens */
export async function held_application(
  db: DbOrTx,
  npo_id: number,
  email: string
): Promise<string | null> {
  const [row] = await db
    .select({ id: registrations.id })
    .from(registrations)
    .where(
      and(
        eq(registrations.status_approved_npo_id, npo_id),
        eq(registrations.r_id, email),
        held_shut(npo_id)
      )
    )
    .limit(1);
  return row?.id ?? null;
}

/** whether the nonprofit is accepted but held shut until its site is ready */
export async function is_held_shut(
  db: DbOrTx,
  npo_id: number
): Promise<boolean> {
  const [row] = await db
    .select({ npo_id: hosted_sites.npo_id })
    .from(hosted_sites)
    .where(and(eq(hosted_sites.npo_id, npo_id), held_shut(npo_id)))
    .limit(1);
  return row !== undefined;
}

/** every nonprofit the person can open */
export async function reachable_npos(
  db: DbOrTx,
  user_id: string
): Promise<{ npo_id: number }[]> {
  const held = await db
    .select({
      npo_id: user_npo_memberships.npo_id,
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
  return [...held, ...listed];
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

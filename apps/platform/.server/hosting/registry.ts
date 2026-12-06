import { and, asc, eq, gt, isNotNull, or, type SQL, sql } from "drizzle-orm";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { partner_keys } from "../pg/schema/partner";
import { type ILabelSource, label_base, label_candidates } from "./label";

export type SiteRow = typeof hosted_sites.$inferSelect;
type Insertable = Omit<
  typeof hosted_sites.$inferInsert,
  "npo_id" | "label" | "created_at"
>;
/** a value, or `sql\`now()\`` for a time column */
export type SitePatch = { [K in keyof Insertable]?: Insertable[K] | SQL };

export async function get_site(
  db: DbOrTx,
  npo_id: number
): Promise<SiteRow | null> {
  const [row] = await db
    .select()
    .from(hosted_sites)
    .where(eq(hosted_sites.npo_id, npo_id));
  return row ?? null;
}

export async function list_sites(db: DbOrTx): Promise<SiteRow[]> {
  return db.select().from(hosted_sites).orderBy(asc(hosted_sites.label));
}

/** the nonprofit's row, created on first call. the unique indexes are the
 * lock: an insert that conflicts on the label tries the next candidate, one
 * that conflicts on the nonprofit means a concurrent call won and its row is
 * returned. no row is ever overwritten, so a rerun keeps the first label */
export async function reserve_site(
  db: DbOrTx,
  src: ILabelSource
): Promise<SiteRow> {
  for (const label of label_candidates(label_base(src))) {
    const existing = await get_site(db, src.npo_id);
    if (existing) return existing;
    const [row] = await db
      .insert(hosted_sites)
      .values({ npo_id: src.npo_id, label })
      .onConflictDoNothing()
      .returning();
    if (row) return row;
  }
  throw new Error("unreachable: candidates never end");
}

export async function update_site(
  db: DbOrTx,
  npo_id: number,
  patch: SitePatch
): Promise<SiteRow> {
  const [row] = await db
    .update(hosted_sites)
    .set({ ...patch, updated_at: sql`now()` })
    .where(eq(hosted_sites.npo_id, npo_id))
    .returning();
  if (!row) throw new Error(`no hosted site for nonprofit ${npo_id}`);
  return row;
}

/** `patch` written only if the row is still the one `read`: any write since
 * moved `updated_at`. null when one did, so the newer write stands */
export async function update_site_if_unchanged(
  db: DbOrTx,
  read: SiteRow,
  patch: SitePatch
): Promise<SiteRow | null> {
  const [row] = await db
    .update(hosted_sites)
    .set({ ...patch, updated_at: sql`now()` })
    .where(
      and(
        eq(hosted_sites.npo_id, read.npo_id),
        eq(hosted_sites.updated_at, read.updated_at)
      )
    )
    .returning();
  return row ?? null;
}

/** `patch` written only while the row is still live on the partner key `read`
 * holds; null once it failed or a new attempt replaced the key. other writes
 * since (a refresh recording a new version) do not stand in its way */
export async function update_site_if_same_live(
  db: DbOrTx,
  read: SiteRow,
  patch: SitePatch
): Promise<SiteRow | null> {
  const [row] = await db
    .update(hosted_sites)
    .set({ ...patch, updated_at: sql`now()` })
    .where(
      and(
        eq(hosted_sites.npo_id, read.npo_id),
        eq(hosted_sites.state, "live"),
        // an adopted tenant's row may hold no key
        sql`${hosted_sites.partner_key_id} is not distinct from ${read.partner_key_id}`
      )
    )
    .returning();
  return row ?? null;
}

/** hosting's answer, as `patch`, written over `read` unless a write landed
 * since (null then). `refreshed_at` is always stamped, but `updated_at` moves
 * only when a column the answer carries changed, so an answer that changes
 * nothing leaves every other writer's read of the row current */
export async function record_answer(
  db: DbOrTx,
  read: SiteRow,
  patch: SitePatch
): Promise<SiteRow | null> {
  const changed = sql.join(
    Object.entries(patch)
      .filter(([col]) => col !== "refreshed_at")
      .map(
        ([col, value]) =>
          // set expressions read the row as it was before this update
          sql`${hosted_sites[col as keyof SitePatch]} is distinct from ${value}`
      ),
    sql` or `
  );
  const [row] = await db
    .update(hosted_sites)
    .set({
      ...patch,
      refreshed_at: sql`now()`,
      updated_at: sql`case when ${changed} then now() else ${hosted_sites.updated_at} end`,
    })
    .where(
      and(
        eq(hosted_sites.npo_id, read.npo_id),
        eq(hosted_sites.updated_at, read.updated_at)
      )
    )
    .returning();
  return row ?? null;
}

/** how long a `creating` row's last write keeps its creation attempt owned.
 * the attempt's hosting call times out well inside it */
export const ATTEMPT_LEASE_SECONDS = 120;

/** true while the row, as `read` it, is a creation attempt that wrote within
 * the lease, or has a repair pending whose key was minted within it, whatever
 * its state: that attempt's key is in flight and must not be revoked. a
 * refresh moves the state and `updated_at` but never the pending repair, so
 * the repair's lease runs from its key's own mint time. the database's clock
 * decides, as it stamped the write */
export async function attempt_in_flight(
  db: DbOrTx,
  read: SiteRow
): Promise<boolean> {
  const lease = sql`now() - make_interval(secs => ${ATTEMPT_LEASE_SECONDS})`;
  const [row] = await db
    .select({ held: sql<boolean>`true` })
    .from(hosted_sites)
    .where(
      and(
        eq(hosted_sites.npo_id, read.npo_id),
        or(
          and(
            eq(hosted_sites.state, "creating"),
            isNotNull(hosted_sites.partner_key_id),
            gt(hosted_sites.updated_at, lease)
          ),
          sql`exists (select 1 from ${partner_keys} where ${partner_keys.id} = ${hosted_sites.repair_key_id} and ${partner_keys.created_at} > ${lease})`
        )
      )
    );
  return Boolean(row);
}

/** `patch` written only while `repair_key_id` is still the pending repair on
 * the row, clearing it in the same write (compare and set). null when another
 * attempt owns the row by now */
export async function update_site_if_repair_owned(
  db: DbOrTx,
  npo_id: number,
  repair_key_id: string,
  patch: SitePatch,
  /** the pending repair left in its place: an earlier lost repair's key that
   * this one took over and has not yet been able to revoke */
  next_pending: string | null = null
): Promise<SiteRow | null> {
  const [row] = await db
    .update(hosted_sites)
    .set({ ...patch, repair_key_id: next_pending, updated_at: sql`now()` })
    .where(
      and(
        eq(hosted_sites.npo_id, npo_id),
        eq(hosted_sites.repair_key_id, repair_key_id)
      )
    )
    .returning();
  return row ?? null;
}

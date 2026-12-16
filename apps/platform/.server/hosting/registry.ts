import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { partner_keys, partner_members } from "../pg/schema/partner";
import { partner_key_live } from "./key-live";
import { type ILabelSource, label_base, label_candidates } from "./label";

/** the key code uses node:crypto: loaded only when a key is revoked, so a
 * browser-mode test that approves an application never pulls it in */
const revoke_key: typeof import("../partner/keys").revoke_key = async (
  ...args
) => (await import("../partner/keys")).revoke_key(...args);

export type SiteRow = typeof hosted_sites.$inferSelect;
type Insertable = Omit<
  typeof hosted_sites.$inferInsert,
  "npo_id" | "label" | "created_at"
>;
/** a value, or `sql\`now()\`` for a time column */
export type SitePatch = { [K in keyof Insertable]?: Insertable[K] | SQL };

/** the value every write to a row stamps `updated_at` with: the clock, but
 * never at or behind the row's own last stamp. a write guarded on `updated_at`
 * compares it with what it read, so a later write must always move it, or the
 * guard passes and overwrites the newer write. `now()` alone does not: it is
 * fixed for a whole transaction, so two writes inside one stamp the same value,
 * and a coarse clock (a millisecond in the test database) does the same across
 * transactions. a set expression reads the row as it was before the update */
const next_stamp = sql`greatest(now(), ${hosted_sites.updated_at} + interval '1 millisecond')`;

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

/** `partner_key_live` for the nonprofits among `npo_ids` that hold a site */
export async function sites_with_live_key(
  db: DbOrTx,
  npo_ids: number[]
): Promise<Set<number>> {
  if (npo_ids.length === 0) return new Set();
  const rows = await db
    .select({ npo_id: hosted_sites.npo_id })
    .from(hosted_sites)
    .where(and(inArray(hosted_sites.npo_id, npo_ids), partner_key_live));
  return new Set(rows.map((r) => r.npo_id));
}

/** the nonprofit's row, created on first call. the unique indexes are the
 * lock: an insert that conflicts on the label tries the next candidate, one
 * that conflicts on the nonprofit means a concurrent call won and its row is
 * returned. no row is ever overwritten, so a rerun keeps the first label.
 * `from_application` is the acceptance's call: it holds the nonprofit's admin
 * shut until the site is ready */
export async function reserve_site(
  db: DbOrTx,
  src: ILabelSource,
  opts: { from_application: boolean } = { from_application: false }
): Promise<SiteRow> {
  for (const label of label_candidates(label_base(src))) {
    const existing = await get_site(db, src.npo_id);
    if (existing) return existing;
    // a list stored before the site existed is stale: the site's first list
    // sets it whatever its version. a repeat attempt returned the row above and
    // never reaches this, so a stored list is kept
    const row = await db.transaction(async (tx) => {
      const [made] = await tx
        .insert(hosted_sites)
        .values({ npo_id: src.npo_id, label, ...opts })
        .onConflictDoNothing()
        .returning();
      if (made) {
        await tx
          .delete(partner_members)
          .where(eq(partner_members.npo_id, src.npo_id));
      }
      return made;
    });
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
    .set({ ...patch, updated_at: next_stamp })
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
    .set({ ...patch, updated_at: next_stamp })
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
    .set({ ...patch, updated_at: next_stamp })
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
      updated_at: sql`case when ${changed} then ${next_stamp} else ${hosted_sites.updated_at} end`,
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
          // the newest pending repair key is the one whose lease counts
          sql`exists (select 1 from ${partner_keys} where ${partner_keys.id} = (${hosted_sites.repair_key_ids})[cardinality(${hosted_sites.repair_key_ids})] and ${partner_keys.created_at} > ${lease})`
        )
      )
    );
  return Boolean(row);
}

/** a repair's hosting call succeeded. when its key is still the newest pending
 * one on the row (compare and set, the row locked), writes `patch`, empties the
 * list and revokes `revoke` and every other pending key, all in one
 * transaction. null, with nothing written or revoked, when another attempt
 * owns the row by now */
export async function settle_repair(
  db: DbOrTx,
  args: {
    npo_id: number;
    key_id: string;
    patch: SitePatch;
    /** the partner key this repair replaces */
    revoke: string | null;
    by: string | null;
  }
): Promise<SiteRow | null> {
  return db.transaction(async (tx) => {
    const [cur] = await tx
      .select({ ids: hosted_sites.repair_key_ids })
      .from(hosted_sites)
      .where(eq(hosted_sites.npo_id, args.npo_id))
      .for("update");
    const ids = cur?.ids ?? [];
    if (ids.at(-1) !== args.key_id) return null;
    const [row] = await tx
      .update(hosted_sites)
      .set({ ...args.patch, repair_key_ids: [], updated_at: next_stamp })
      .where(eq(hosted_sites.npo_id, args.npo_id))
      .returning();
    const others = ids.filter((id) => id !== args.key_id);
    for (const id of [args.revoke, ...others]) {
      if (id) {
        await revoke_key(tx, {
          id,
          npo_id: args.npo_id,
          revoked_by: args.by,
        });
      }
    }
    return row ?? null;
  });
}

/** a repair's own key is dropped (hosting refused it, or its reply came after
 * another attempt owns the row): revoked and removed from the list in one
 * transaction, whenever it arrives. no other id and no working key is
 * touched. `owned` says whether the repair was still the newest on the row.
 * only an owner moves the row's `updated_at` (a repair that lost it must not
 * break another attempt's compare-and-set on the row) and only an owner's
 * failure may be written to the row. `row` is the row as it now is, or null
 * when it is gone */
export async function release_repair_key(
  db: DbOrTx,
  args: { npo_id: number; key_id: string; by: string | null }
): Promise<{ row: SiteRow | null; owned: boolean }> {
  return db.transaction(async (tx) => {
    const [cur] = await tx
      .select({ ids: hosted_sites.repair_key_ids })
      .from(hosted_sites)
      .where(eq(hosted_sites.npo_id, args.npo_id))
      .for("update");
    const ids = cur?.ids ?? [];
    const owned = ids.at(-1) === args.key_id;
    let row: SiteRow | null = null;
    if (ids.includes(args.key_id)) {
      [row] = await tx
        .update(hosted_sites)
        .set({
          repair_key_ids: sql`array_remove(${hosted_sites.repair_key_ids}, ${args.key_id})`,
          ...(owned ? { updated_at: next_stamp } : {}),
        })
        .where(eq(hosted_sites.npo_id, args.npo_id))
        .returning();
    } else if (cur) {
      row = (await get_site(tx, args.npo_id)) ?? null;
    }
    await revoke_key(tx, {
      id: args.key_id,
      npo_id: args.npo_id,
      revoked_by: args.by,
    });
    return { row: row ?? null, owned };
  });
}

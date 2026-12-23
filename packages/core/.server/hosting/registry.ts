import {
  and,
  asc,
  eq,
  gt,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { partner_keys, partner_members } from "../pg/schema/partner";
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
 * moved `updated_at`. null when one did, so the newer write stands.
 * `keep_lease` advances `updated_at` by 1 ms from `read.updated_at` instead
 * of jumping to `now()`, so recording a retryable error preserves the CAS
 * guard without restarting the attempt's lease */
export async function update_site_if_unchanged(
  db: DbOrTx,
  read: SiteRow,
  patch: SitePatch,
  opts?: { keep_lease?: boolean }
): Promise<SiteRow | null> {
  const stamp = opts?.keep_lease
    ? sql`${hosted_sites.updated_at} + interval '1 millisecond'`
    : next_stamp;
  const [row] = await db
    .update(hosted_sites)
    .set({ ...patch, updated_at: stamp })
    .where(
      and(
        eq(hosted_sites.npo_id, read.npo_id),
        eq(hosted_sites.updated_at, read.updated_at)
      )
    )
    .returning();
  return row ?? null;
}

/** `patch` written only while the row is still live, not yet ready, and on the
 * credentials `read` holds; null once it failed, became ready, lacks live
 * credentials, or a new attempt replaced them. other writes since (a refresh
 * recording a new version) do not stand in its way */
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
        isNull(hosted_sites.ready_at),
        isNotNull(hosted_sites.connector_key_sealed),
        isNotNull(hosted_sites.platform_client_id),
        isNotNull(hosted_sites.platform_client_secret_sealed),
        sql`${hosted_sites.platform_client_id} is not distinct from ${read.platform_client_id}`,
        sql`${hosted_sites.connector_key_sealed} is not distinct from ${read.connector_key_sealed}`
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
 * the lease, or has a repair pending whose attempt started within it, whatever
 * its state: that attempt is in flight and must not be replaced. a refresh
 * moves the state and `updated_at` but never the pending repair, so the
 * repair's lease runs from its own start time. the database's clock decides,
 * as it stamped the write */
export async function attempt_in_flight(
  db: DbOrTx,
  read: SiteRow
): Promise<boolean> {
  const lease = sql`now() - make_interval(secs => ${ATTEMPT_LEASE_SECONDS})`;
  const last_repair = sql`(${hosted_sites.repair_key_ids})[cardinality(${hosted_sites.repair_key_ids})]`;
  const repair_ts = sql`split_part(${last_repair}, '@', 2)`;
  const [row] = await db
    .select({ held: sql<boolean>`true` })
    .from(hosted_sites)
    .where(
      and(
        eq(hosted_sites.npo_id, read.npo_id),
        or(
          and(
            eq(hosted_sites.state, "creating"),
            or(
              isNotNull(hosted_sites.connector_key_sealed),
              isNotNull(hosted_sites.partner_key_id)
            ),
            gt(hosted_sites.updated_at, lease)
          ),
          // the newest pending repair token is `<uuid>@<epoch_s>` stamped by
          // postgres `now()`, or a legacy partner_keys id
          sql`(cardinality(${hosted_sites.repair_key_ids}) > 0 and (
            (${repair_ts} ~ '^[0-9]+$' and to_timestamp(${repair_ts}::double precision) > ${lease})
            or exists (select 1 from ${partner_keys} where ${partner_keys.id} = ${last_repair} and ${partner_keys.created_at} > ${lease})
          ))`
        )
      )
    );
  return Boolean(row);
}

/** a repair's hosting call succeeded. when its attempt token is still the
 * newest pending one on the row (compare and set, the row locked), writes
 * `patch`, empties the list, and revokes any legacy partner keys listed, all
 * in one transaction. null, with nothing written, when another attempt owns
 * the row by now */
export async function settle_repair(
  db: DbOrTx,
  args: {
    npo_id: number;
    key_id: string;
    patch: SitePatch;
    /** legacy partner key this repair replaces, if any */
    revoke?: string | null;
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
    const token_id = (entry: string) => entry.split("@")[0];
    if (token_id(ids.at(-1) ?? "") !== args.key_id) return null;
    const [row] = await tx
      .update(hosted_sites)
      .set({ ...args.patch, repair_key_ids: [], updated_at: next_stamp })
      .where(eq(hosted_sites.npo_id, args.npo_id))
      .returning();
    const others = ids.filter(
      (id) => token_id(id) !== args.key_id && !id.includes("@")
    );
    for (const id of [args.revoke ?? null, ...others]) {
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

/** a repair's own attempt token is dropped (hosting refused it, or its reply
 * came after another attempt owns the row): removed from the list in one
 * transaction, whenever it arrives. no other id and no working credentials
 * are touched. `owned` says whether the repair was still the newest on the
 * row. only an owner moves the row's `updated_at` (a repair that lost it must
 * not break another attempt's compare-and-set on the row) and only an owner's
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
    const token_id = (entry: string) => entry.split("@")[0];
    const owned = token_id(ids.at(-1) ?? "") === args.key_id;
    const match = ids.find((entry) => token_id(entry) === args.key_id);
    let row: SiteRow | null = null;
    if (match) {
      [row] = await tx
        .update(hosted_sites)
        .set({
          repair_key_ids: sql`array_remove(${hosted_sites.repair_key_ids}, ${match})`,
          ...(owned ? { updated_at: next_stamp } : {}),
        })
        .where(eq(hosted_sites.npo_id, args.npo_id))
        .returning();
    } else if (cur) {
      row = (await get_site(tx, args.npo_id)) ?? null;
    }
    if (match && !match.includes("@")) {
      await revoke_key(tx, {
        id: match,
        npo_id: args.npo_id,
        revoked_by: args.by,
      });
    }
    return { row: row ?? null, owned };
  });
}

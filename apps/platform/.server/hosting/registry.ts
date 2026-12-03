import { asc, eq, type SQL, sql } from "drizzle-orm";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites } from "../pg/schema/hosted-sites";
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

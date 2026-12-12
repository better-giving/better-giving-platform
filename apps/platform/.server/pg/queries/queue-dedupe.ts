import { eq, lte, sql } from "drizzle-orm";
import { db } from "../db";
import { queue_dedupe as t } from "../schema/queue-dedupe";
import type { DbOrTx } from "./helpers";

/** claims `key` for a send: true when no row held it inside `window_ms`, so the
 * caller sends; false when a send already did, so the caller drops its own.
 * one statement, so concurrent senders from any instance serialize on the row.
 * a row past the window is re-stamped in place rather than waiting on a sweep. */
export async function queue_dedupe_claim(
  key: string,
  window_ms: number,
  conn: DbOrTx = db
): Promise<boolean> {
  const rows = await conn
    .insert(t)
    .values({ key })
    .onConflictDoUpdate({
      target: t.key,
      set: { claimed_at: sql`now()` },
      setWhere: sql`${t.claimed_at} <= now() - ${window_ms} * interval '1 millisecond'`,
    })
    .returning({ key: t.key });
  return rows.length > 0;
}

/** hands a claim back, for a send that failed after taking it: the producer's
 * own retry must not be dropped as a repeat of a message that never left */
export async function queue_dedupe_release(
  key: string,
  conn: DbOrTx = db
): Promise<void> {
  await conn.delete(t).where(eq(t.key, key));
}

/** deletes up to `batch` claims stamped at or before `before`, and returns how
 * many went. the batch bounds the latency of the send that pays for it. */
export async function queue_dedupe_sweep(
  before: string,
  conn: DbOrTx = db,
  batch = 1000
): Promise<number> {
  const old = conn
    .select({ key: t.key })
    .from(t)
    .where(lte(t.claimed_at, before))
    .limit(batch);
  const gone = await conn
    .delete(t)
    .where(sql`${t.key} in (${old})`)
    .returning({ key: t.key });
  return gone.length;
}

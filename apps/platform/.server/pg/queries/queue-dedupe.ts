import { and, lte, sql } from "drizzle-orm";
import { db } from "../db";
import { queue_dedupe as t } from "../schema/queue-dedupe";
import type { DbOrTx } from "./helpers";

// Keep handler starts across delayed redelivery. The permanent payment
// constraint lives on the distribution, independently of queue retention.
export const START_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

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

/** Only a confirmed send commits its claim. A concurrent retry waits for
 * that decision. A lost connection rolls back an uncommitted claim without
 * requiring another query against the same unavailable database.
 *
 * The queue can accept a message before the database commit fails. The
 * consumer still has to protect settlement against duplicate envelopes. */
export function queue_send_once(
  key: string,
  window_ms: number,
  send: () => Promise<void>,
  conn: DbOrTx = db
): Promise<boolean> {
  return conn.transaction(async (tx) => {
    if (!(await queue_dedupe_claim(key, window_ms, tx))) return false;
    await send();
    return true;
  });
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
    // A sender may have renewed a selected key while the delete waited.
    .where(and(lte(t.claimed_at, before), sql`${t.key} in (${old})`))
    .returning({ key: t.key });
  return gone.length;
}

import { and, desc, eq, sql } from "drizzle-orm";
import type {
  IBalanceTx,
  IBalanceTxsPageOptions,
  TAccount,
  TStatus,
} from "@/balance-txs";
import { db } from "../db";
import { bal_txs } from "../schema/bal-tx";
import type { DbOrTx, IPage } from "./helpers";
import { date_id_keyset, encode_date_id_cursor } from "./helpers";

export async function bal_tx_get(id: string): Promise<IBalanceTx | undefined> {
  const [row] = await db.select().from(bal_txs).where(eq(bal_txs.id, id));
  return row;
}

export async function bal_tx_put(db: DbOrTx, data: IBalanceTx) {
  await db.insert(bal_txs).values(data);
}

/**
 * settles a pending tx. returns the updated row, or `null` when the tx is
 * missing or no longer pending — on `null` the caller must not run the
 * settlement's side effects.
 */
export async function bal_tx_update_status(
  db: DbOrTx,
  id: string,
  status: Exclude<TStatus, "pending">
): Promise<IBalanceTx | null> {
  const [row] = await db
    .update(bal_txs)
    .set({ status, date_updated: new Date().toISOString() })
    .where(and(eq(bal_txs.id, id), eq(bal_txs.status, "pending")))
    .returning();
  return row ?? null;
}

/** paginated by npo + account, ordered by date_created DESC, id DESC */
export async function bal_tx_npo_txs(
  npo_id: number,
  account: TAccount,
  opts?: { limit?: number; next?: string }
): Promise<IPage<IBalanceTx>> {
  const { limit = 10, next } = opts || {};

  const rows = await db
    .select()
    .from(bal_txs)
    .where(
      and(
        eq(bal_txs.npo_id, npo_id),
        eq(bal_txs.account, account),
        date_id_keyset(bal_txs.date_created, bal_txs.id, next)
      )
    )
    .orderBy(desc(bal_txs.date_created), desc(bal_txs.id))
    .limit(limit + 1);

  const has_more = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items,
    next: has_more
      ? encode_date_id_cursor(last?.date_created, last?.id)
      : undefined,
  };
}

/** paginated by account + status, ordered by date_created DESC, id DESC */
export async function bal_txs_list({
  limit = 10,
  next,
  status = "pending",
  acc = "lock",
  outflow_only,
}: IBalanceTxsPageOptions = {}): Promise<IPage<IBalanceTx>> {
  const rows = await db
    .select()
    .from(bal_txs)
    .where(
      and(
        eq(bal_txs.account, acc),
        eq(bal_txs.status, status),
        outflow_only
          ? sql`${bal_txs.bal_end} < ${bal_txs.bal_begin}`
          : undefined,
        date_id_keyset(bal_txs.date_created, bal_txs.id, next)
      )
    )
    .orderBy(desc(bal_txs.date_created), desc(bal_txs.id))
    .limit(limit + 1);

  const has_more = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items,
    next: has_more
      ? encode_date_id_cursor(last?.date_created, last?.id)
      : undefined,
  };
}

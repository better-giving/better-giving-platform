import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "../pg/queries/helpers";
import { donations } from "../pg/schema/donation";
import { partner_payments } from "../pg/schema/partner";

/** joins a replaced payment's gift id to its payment id in the renamed row */
export const SUPERSEDED = "#superseded#";

const PAID = new Set(["settled", "refunded", "refunded_loss"]);

const STATUS = {
  created: "pending",
  intent: "pending",
  confirmed: "pending",
  settled: "succeeded",
  refunded: "succeeded",
  refunded_loss: "succeeded",
  failed: "failed",
  expired: "cancelled",
  cancelled: "cancelled",
} as const;

/** the nonprofit's payment as the wire shape holds it, null when it is not
 * theirs. `id` is the donation id, which every processor event names. kept
 * apart from `payments.ts` so the events can read a payment without loading
 * every rail's client */
export async function payment_of(
  db: DbOrTx,
  npo_id: number,
  id: string
): Promise<Record<string, unknown> | null> {
  const [row] = await db
    .select({
      gift_id: partner_payments.gift_id,
      superseded_at: partner_payments.superseded_at,
      method: partner_payments.method,
      currency: partner_payments.currency,
      amount: partner_payments.amount,
      status: donations.status,
      occurred_at: donations.updated_at,
    })
    .from(partner_payments)
    .innerJoin(donations, eq(donations.id, partner_payments.donation_id))
    .where(
      and(
        eq(partner_payments.npo_id, npo_id),
        eq(partner_payments.donation_id, id)
      )
    );
  if (!row) return null;
  return {
    id,
    // a replaced payment's row carries its gift id and its own id joined
    gift_id: row.superseded_at
      ? row.gift_id.slice(0, row.gift_id.lastIndexOf(SUPERSEDED))
      : row.gift_id,
    // a replaced order is cancelled, unless the donor paid it anyway: money
    // moved wins over the tombstone
    status:
      row.superseded_at && !PAID.has(row.status)
        ? "cancelled"
        : (STATUS[row.status as keyof typeof STATUS] ?? "pending"),
    method: row.method,
    amount: row.amount,
    currency: row.currency,
    fee: null,
    occurred_at: new Date(row.occurred_at).toISOString(),
  };
}

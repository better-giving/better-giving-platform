import { and, eq, sql } from "drizzle-orm";
import { snap } from "@/helpers/decimal";
import type { DbOrTx } from "../pg/queries/helpers";
import { donations } from "../pg/schema/donation";
import { type IPartnerArrival, partner_payments } from "../pg/schema/partner";

/** `n` in its shortest round-trip digits as a plain decimal string, never in
 * exponent form. not `toFixed`: past a double's precision it prints binary
 * noise, which can read below the amount (5000000.1235 → …123499999754) */
export function decimal_str(n: number): string {
  const s = String(n);
  const [mantissa, exp] = s.split("e");
  if (exp === undefined) return s;
  const neg = mantissa.startsWith("-");
  const [int, frac = ""] = mantissa.replace("-", "").split(".");
  const digits = int + frac;
  const point = int.length + Number(exp);
  const plain =
    point <= 0
      ? `0.${"0".repeat(-point)}${digits}`
      : point >= digits.length
        ? digits + "0".repeat(point - digits.length)
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return neg ? `-${plain}` : plain;
}

/** a computed coin amount, snapped off float drift, as a plain decimal string */
export const coin_str = (n: number): string => decimal_str(snap(n));

/** joins a replaced payment's gift id to its payment id in the renamed row */
export const SUPERSEDED = "#superseded#";
/** joins a repeat deposit's gift id to its own payment id: the gift's first
 * payment keeps the gift id itself */
export const REPEAT = "#repeat#";
/** joins a recurring gift's id to a later collection's payment id: its first
 * collection is the plan's own row */
export const CHARGE = "#charge#";

/** the site's gift id, out of a row's that ends joined to its payment id */
const site_gift_id = (row_gift_id: string, id: string): string => {
  for (const s of [SUPERSEDED, REPEAT, CHARGE]) {
    if (row_gift_id.endsWith(`${s}${id}`)) {
      return row_gift_id.slice(0, -`${s}${id}`.length);
    }
  }
  return row_gift_id;
};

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
      arrival: partner_payments.arrival,
      recurring_id: partner_payments.recurring_id,
      status: donations.status,
      coin: donations.currency,
      coin_parts: sql<number>`${donations.amount_base} + ${donations.amount_tip} + ${donations.amount_fee_allowance}`,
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
  const arrival = arrival_of(row);
  return {
    id,
    // a replaced payment's row, a repeat deposit's and a later collection's
    // carry the gift id and their own id joined
    gift_id: site_gift_id(row.gift_id, id),
    ...(row.recurring_id && { recurring_id: row.recurring_id }),
    // a replaced order is cancelled, unless the donor paid it anyway: money
    // moved wins over the tombstone
    status:
      row.superseded_at && !PAID.has(row.status)
        ? "cancelled"
        : (STATUS[row.status as keyof typeof STATUS] ?? "pending"),
    method: row.method,
    amount: row.arrival?.amount ?? row.amount,
    currency: row.currency,
    fee: null,
    occurred_at: new Date(row.occurred_at).toISOString(),
    ...(arrival && { arrival }),
  };
}

/** a paid crypto payment's `arrival`. one settled with no deposit on record
 * (staff settled it) is valued at the quote it was made with */
function arrival_of(row: {
  method: string;
  status: string;
  arrival: IPartnerArrival | null;
  coin: string;
  coin_parts: number;
}) {
  if (row.arrival) {
    const { amount: _, ...wire } = row.arrival;
    return wire;
  }
  if (row.method !== "crypto" || !PAID.has(row.status)) return null;
  return {
    coin: row.coin,
    coin_amount: coin_str(Number(row.coin_parts)),
    valued_by: "processor_estimate" as const,
    repeat_of: null,
  };
}

import { and, eq, sql } from "drizzle-orm";
import { type IAllocation, is_cancelled_duplicate } from "@/donations";
import { is_reversed } from "@/donations/settle";
import { snap } from "@/helpers/decimal";
import { routed_kind, type TRoutedKind } from "@/stripe-connect/sent";
import type { DbOrTx } from "../pg/queries/helpers";
import { owed_on_gift, owed_open_on_gift } from "../pg/queries/owed";
import { dists } from "../pg/schema/dist";
import { donation_settlements, donations } from "../pg/schema/donation";
import {
  type IPartnerAmount,
  type IPartnerArrival,
  partner_payments,
} from "../pg/schema/partner";
import { allocation_row } from "./dashboard/rows";
import { in_usd, usd_rate } from "./money";
import { is_pledge_method } from "./payment-schema";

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

/** a payment's parts in usd, and the rate they are taken at: the one stored
 * with its donation, so a later rate changes neither */
export function usd_of(
  amount: IPartnerAmount,
  currency: string,
  upusd: number
) {
  const rate = usd_rate(currency, upusd);
  return {
    amount_usd: in_usd(amount, currency, rate),
    usd_per_unit: decimal_str(rate),
  };
}

/** `usd_of` the parts on the payment's own row: what its site asked for, or
 * what a pledge arrived as. null when it has no donation */
export async function asked_in_usd(
  db: DbOrTx,
  npo_id: number,
  donation_id: string
): Promise<ReturnType<typeof usd_of> | null> {
  const [row] = await db
    .select({
      amount: partner_payments.amount,
      currency: partner_payments.currency,
      upusd: donations.upusd,
    })
    .from(partner_payments)
    .innerJoin(donations, eq(donations.id, partner_payments.donation_id))
    .where(
      and(
        eq(partner_payments.npo_id, npo_id),
        eq(partner_payments.donation_id, donation_id)
      )
    );
  return row ? usd_of(row.amount, row.currency, row.upusd) : null;
}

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

const REFUNDED = new Set(["refunded", "refunded_loss"]);

/** whether the payment's money ever settled: a deposit's arrival or a
 * settlement on record. a refund leaves either in place, and nowpayments marks
 * a payment it returned before settling `refunded` with neither */
export const ever_settled = sql<boolean>`(${partner_payments.arrival} is not null or exists (select 1 from ${donation_settlements} where ${donation_settlements.donation_id} = ${donations.id}))`;

export const arrival_fields = {
  status: donations.status,
  settled: ever_settled,
  coin: donations.currency,
  coin_parts: sql<number>`${donations.amount_base} + ${donations.amount_tip} + ${donations.amount_fee_allowance}`,
};

/** settled, or refunded after it settled */
export const is_paid = (status: string, settled: boolean): boolean =>
  status === "settled" || (REFUNDED.has(status) && settled);

/** refunded with nothing ever settled: the gift was never made */
export const refunded_unsettled = (status: string, settled: boolean): boolean =>
  REFUNDED.has(status) && !settled;

const STATUS = {
  created: "pending",
  intent: "pending",
  confirmed: "pending",
  settled: "succeeded",
  refunded: "refunded",
  refunded_loss: "refunded",
  failed: "failed",
  expired: "cancelled",
  cancelled: "cancelled",
} as const;

/** the nonprofit's payment as the wire shape holds it, null when it is not
 * theirs. `id` is the donation id, which every processor event names. kept
 * apart from `apps/partner-api/src/partner/payments.ts` so the events can read
 * a payment without loading every rail's client */
export async function payment_of(db: DbOrTx, npo_id: number, id: string) {
  const [row] = await db
    .select({
      gift_id: partner_payments.gift_id,
      superseded_at: partner_payments.superseded_at,
      method: partner_payments.method,
      currency: partner_payments.currency,
      amount: partner_payments.amount,
      arrival: partner_payments.arrival,
      recurring_id: partner_payments.recurring_id,
      ...arrival_fields,
      upusd: donations.upusd,
      settled_on: donation_settlements.date,
      given_on: donations.created_at,
      updated_at: donations.updated_at,
      dist_status: dists.status,
      net: dists.net,
      fee_base: dists.fee_base,
      fee_fsa: dists.fee_fsa,
      fee_processing: dists.fee_processing,
      fee_allowance: dists.fee_allowance,
      alloc: dists.alloc,
      routed_to: dists.stripe_routed_to,
      transfer_id: dists.stripe_transfer_id,
      owed_back: owed_on_gift(dists.donation_id, dists.to_id),
      owed_open: owed_open_on_gift(dists.donation_id, dists.to_id),
      dist_created_at: dists.date_created,
    })
    .from(partner_payments)
    .innerJoin(donations, eq(donations.id, partner_payments.donation_id))
    .leftJoin(
      donation_settlements,
      eq(donation_settlements.donation_id, partner_payments.donation_id)
    )
    // the nonprofit's share, written when the gift is distributed after it
    // settles
    .leftJoin(
      dists,
      and(
        eq(dists.donation_id, partner_payments.donation_id),
        eq(dists.to_id, partner_payments.npo_id)
      )
    )
    .where(
      and(
        eq(partner_payments.npo_id, npo_id),
        eq(partner_payments.donation_id, id)
      )
    );
  if (!row) return null;
  const amount = row.arrival?.amount ?? row.amount;
  const paid = is_paid(row.status, row.settled);
  const arrival = arrival_of({ ...row, paid });
  // both are set on every dist, so null means the gift has none yet
  const dist =
    row.dist_status && row.dist_created_at
      ? {
          status: row.dist_status,
          alloc: row.alloc,
          routed_to: row.routed_to,
          transfer_id: row.transfer_id,
          owed_back: row.owed_back,
          owed_open: row.owed_open,
          created_at: row.dist_created_at,
        }
      : null;
  return {
    id,
    // a replaced payment's row, a repeat deposit's and a later collection's
    // carry the gift id and their own id joined
    gift_id: site_gift_id(row.gift_id, id),
    ...(row.recurring_id && { recurring_id: row.recurring_id }),
    // a replaced order is cancelled, unless the donor paid it anyway (money
    // moved wins over the tombstone) or it had failed, as the site was told
    status:
      row.superseded_at && !paid && row.status !== "failed"
        ? "cancelled"
        : refunded_unsettled(row.status, row.settled)
          ? "failed"
          : (STATUS[row.status as keyof typeof STATUS] ?? "pending"),
    method: row.method,
    amount,
    currency: row.currency,
    ...usd_of(amount, row.currency, row.upusd),
    fee: null,
    net_usd: row.net === null ? null : decimal_str(row.net),
    fees_usd: dist ? fees_of(row) : null,
    // the settlement's date stays put when a refund changes the payment. staff
    // record a pledge after it arrives, so a pledge takes its donation's date,
    // which is the day it arrived
    occurred_at: new Date(
      row.settled_on && is_pledge_method(row.method)
        ? row.given_on
        : (row.settled_on ?? row.updated_at)
    ).toISOString(),
    ...(arrival && { arrival }),
    ...split_of(row.status, dist),
  };
}

/** what the nonprofit's share was charged, as its donations page shows it. the
 * processing fee is stated even when the donor covered it */
const fees_of = (d: {
  fee_base: number | null;
  fee_fsa: number | null;
  fee_processing: number | null;
  fee_allowance: number | null;
}) => ({
  base: decimal_str(d.fee_base ?? 0),
  fiscal_sponsorship: decimal_str(d.fee_fsa ?? 0),
  processing: decimal_str(d.fee_processing ?? 0),
  processing_covered_by_donor: (d.fee_allowance ?? 0) > 0,
});

interface IDistSplit {
  status: "settled" | "refunded" | "refunded_loss";
  alloc: IAllocation | null;
  routed_to: string | null;
  transfer_id: string | null;
  owed_back: boolean;
  owed_open: boolean;
  created_at: string;
}

/** where the nonprofit's share went: `allocation` is its split into grants,
 * savings and investments, `stripe_payout` how far a share routed to the
 * nonprofit's own Stripe account got. both are null until the gift is
 * distributed, and a routed share has no split */
function split_of(
  donation_status: string,
  d: IDistSplit | null
): {
  allocation: ReturnType<typeof allocation_row> | null;
  stripe_payout: TRoutedKind | null;
} {
  if (!d) return { allocation: null, stripe_payout: null };
  if (!d.routed_to) {
    return {
      allocation: d.alloc ? allocation_row(d.alloc) : null,
      stripe_payout: null,
    };
  }
  // a cancelled duplicate made no refund, so nothing is owed back on it
  const cancelled = is_cancelled_duplicate(donation_status, d.status);
  return {
    allocation: null,
    stripe_payout: routed_kind({
      transfer_id: d.transfer_id,
      reversed: is_reversed(d.status),
      kept: !cancelled && d.owed_back,
      owing: d.owed_open,
      routed_at: d.created_at,
    }),
  };
}

/** a paid crypto payment's `arrival`. one settled with no deposit on record
 * (staff settled it) is valued at the quote it was made with */
export function arrival_of(row: {
  method: string;
  paid: boolean;
  arrival: IPartnerArrival | null;
  coin: string;
  coin_parts: number;
}) {
  if (row.arrival) {
    const { amount: _, ...wire } = row.arrival;
    return wire;
  }
  if (row.method !== "crypto" || !row.paid) return null;
  return {
    coin: row.coin,
    coin_amount: coin_str(Number(row.coin_parts)),
    valued_by: "processor_estimate" as const,
    repeat_of: null,
  };
}

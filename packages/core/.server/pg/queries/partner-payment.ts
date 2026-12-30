import { eq, inArray } from "drizzle-orm";
import type { IAmount } from "@/donations";
import { is_fiat, snap } from "@/helpers/decimal";
import { direct_coin_parts } from "@/helpers/email";
import { in_usd, usd_rate } from "../../partner/money";
import {
  arrival_fields,
  arrival_of,
  is_paid,
} from "../../partner/payment-read";
import { db } from "../db";
import { dists } from "../schema/dist";
import { donations } from "../schema/donation";
import { type IPartnerAmount, partner_payments } from "../schema/partner";
import { rev_logs } from "../schema/revenue";
import type { DbOrTx } from "./helpers";

type Payment = Pick<
  typeof partner_payments.$inferSelect,
  "currency" | "amount" | "arrival" | "method"
> & { status: string; settled: boolean; coin: string; coin_parts: number };

export interface IPartnerDisplay {
  usd: IAmount;
  coin?: IAmount;
}

const payment_fields = {
  method: partner_payments.method,
  currency: partner_payments.currency,
  amount: partner_payments.amount,
  arrival: partner_payments.arrival,
};

/** Match checkout's split of the deposit. The combined fee coverage takes
 * the remaining coin units, or the contribution takes them if there's no fee. */
function split_coin(total: string, parts: IPartnerAmount): IAmount {
  const [whole, fraction = ""] = total.split(".");
  const places = Math.max(8, fraction.length);
  const units = BigInt(whole + fraction.padEnd(places, "0"));
  const fee = parts.gift_fee_cover + parts.contribution_fee_cover;
  const cents = BigInt(parts.gift + parts.contribution + fee);
  if (!cents) return { base: Number(total), tip: 0, fee_allowance: 0 };
  const share = (n: number) => (units * BigInt(n)) / cents;
  const gift = share(parts.gift);
  const tip = fee ? share(parts.contribution) : units - gift;
  const coin = (n: bigint) => Number(`${n}e-${places}`);
  return {
    base: coin(gift),
    tip: coin(tip),
    fee_allowance: coin(units - gift - tip),
  };
}

/** Display amounts in dollars and, for a crypto deposit, in coins.
 * The deposit can differ from the quote, so use its value on arrival. */
export function partner_display(
  payment: Payment,
  upusd: number
): IPartnerDisplay | undefined {
  const { currency, amount, arrival } = payment;
  const parts = arrival?.amount ?? amount;
  const deposit = arrival_of({
    ...payment,
    paid: is_paid(payment.status, payment.settled),
  });
  // A confirmed deposit has its own amount and rate. The quote can differ.
  if (payment.method === "crypto" && !deposit) return undefined;
  const usd = in_usd(parts, currency, usd_rate(currency, upusd));
  return {
    usd: {
      base: usd.gift / 100,
      tip: usd.contribution / 100,
      fee_allowance: (usd.gift_fee_cover + usd.contribution_fee_cover) / 100,
    },
    coin: deposit ? split_coin(deposit.coin_amount, parts) : undefined,
  };
}

export interface IPartnerGift extends Payment {
  gift_url: string | null;
}

/** the partner payment fields receipts read for `donation_id`; null for any
 * donation that no partner site made */
export async function partner_gift_get(
  donation_id: string,
  conn: DbOrTx = db
): Promise<IPartnerGift | null> {
  const [row] = await conn
    .select({
      gift_url: partner_payments.gift_url,
      ...payment_fields,
      ...arrival_fields,
    })
    .from(partner_payments)
    .innerJoin(donations, eq(donations.id, partner_payments.donation_id))
    .where(eq(partner_payments.donation_id, donation_id));
  return row ?? null;
}

/** A donor can see a payment before its distribution has been recorded. */
export async function partner_display_for_list(
  by: "dist" | "donation",
  ids: string[],
  conn: DbOrTx = db
): Promise<Map<string, IPartnerDisplay>> {
  if (!ids.length) return new Map();
  const fields = {
    ...payment_fields,
    ...arrival_fields,
    upusd: donations.upusd,
  };
  const payment = eq(partner_payments.donation_id, donations.id);
  const rows =
    by === "donation"
      ? await conn
          .select({ ...fields, id: donations.id })
          .from(donations)
          .innerJoin(partner_payments, payment)
          .where(inArray(donations.id, ids))
      : await conn
          .select({ ...fields, id: dists.id })
          .from(dists)
          .innerJoin(donations, eq(donations.id, dists.donation_id))
          .innerJoin(partner_payments, payment)
          .where(inArray(dists.id, ids));
  const displays = new Map<string, IPartnerDisplay>();
  for (const row of rows) {
    const display = partner_display(row, row.upusd);
    if (display) displays.set(row.id, display);
  }
  return displays;
}

/** A staff notice uses the receipt amount for a whole contribution.
 * For a partial share of a direct gift, null keeps the distribution's own tip. */
export async function contribution_by_rev_log(
  rev_log_id: string,
  input: number
) {
  const [row] = await db
    .select({
      payment: payment_fields,
      ...arrival_fields,
      upusd: donations.upusd,
      base: donations.amount_base,
      tip: donations.amount_tip,
      fee_allowance: donations.amount_fee_allowance,
    })
    .from(rev_logs)
    .innerJoin(dists, eq(dists.id, rev_logs.donation_id))
    .innerJoin(donations, eq(donations.id, dists.donation_id))
    .leftJoin(partner_payments, eq(partner_payments.donation_id, donations.id))
    .where(eq(rev_logs.id, rev_log_id));
  if (!row) return null;
  if (row.payment) {
    const display = partner_display({ ...row, ...row.payment }, row.upusd);
    if (!display) return null;
    return { value: display.coin?.tip ?? input, usd: display.usd.tip };
  }
  if (is_fiat(row.coin) || snap(row.tip) !== snap(input)) return null;
  return {
    value: direct_coin_parts(row, row.coin).tip,
    usd: row.tip / row.upusd,
  };
}

/** whether the contribution row was shown on the partner payment that made
 * donation `donation_id`. The attribution records this choice when the
 * column is null. Other donations return null. */
export async function partner_contribution_row(
  donation_id: string
): Promise<boolean | null> {
  const [row] = await db
    .select({
      row: partner_payments.contribution_row,
      offered: partner_payments.attribution,
    })
    .from(partner_payments)
    .where(eq(partner_payments.donation_id, donation_id));
  if (!row) return null;
  return row.row ?? row.offered.contribution_offered ?? null;
}

/** the donor's private page for donation `donation_id` on the nonprofit's own
 * site; null for a gift whose site sent none and for any other donation. show
 * it to the gift's own donor only */
export async function partner_gift_url(
  donation_id: string
): Promise<string | null> {
  const [row] = await db
    .select({ gift_url: partner_payments.gift_url })
    .from(partner_payments)
    .where(eq(partner_payments.donation_id, donation_id));
  return row?.gift_url ?? null;
}

import { eq, inArray } from "drizzle-orm";
import type { IAmount } from "@/donations";
import { is_fiat, snap } from "@/helpers/decimal";
import { direct_coin_parts } from "@/helpers/email";
import { in_usd, usd_rate } from "../../partner/money";
import { db } from "../db";
import { dists } from "../schema/dist";
import { donations } from "../schema/donation";
import { type IPartnerAmount, partner_payments } from "../schema/partner";
import { rev_logs } from "../schema/revenue";
import type { DbOrTx } from "./helpers";

type Payment = Pick<
  typeof partner_payments.$inferSelect,
  "currency" | "amount" | "arrival"
>;

interface IDisplay {
  usd: IAmount;
  coin?: IAmount;
}

const payment_fields = {
  currency: partner_payments.currency,
  amount: partner_payments.amount,
  arrival: partner_payments.arrival,
};

/** Split the received coin in checkout order. The last displayed line
 * takes the remainder, including both fee covers when present. */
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

/** The hosted site receives settled cents and the coin quantity that arrived. */
export function partner_display(payment: Payment, upusd: number): IDisplay {
  const { currency, amount, arrival } = payment;
  const parts = arrival?.amount ?? amount;
  const usd = in_usd(parts, currency, usd_rate(currency, upusd));
  return {
    usd: {
      base: usd.gift / 100,
      tip: usd.contribution / 100,
      fee_allowance: (usd.gift_fee_cover + usd.contribution_fee_cover) / 100,
    },
    coin: arrival ? split_coin(arrival.coin_amount, parts) : undefined,
  };
}

export interface IPartnerGift extends Payment {
  gift_url: string | null;
  contribution_row: boolean | null;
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
      row: partner_payments.contribution_row,
      offered: partner_payments.attribution,
      ...payment_fields,
    })
    .from(partner_payments)
    .where(eq(partner_payments.donation_id, donation_id));
  if (!row) return null;
  return {
    gift_url: row.gift_url ?? null,
    // attribution records whether the form showed the row even when the column is null
    contribution_row: row.row ?? row.offered.contribution_offered ?? null,
    currency: row.currency,
    amount: row.amount,
    arrival: row.arrival,
  };
}

/** A donor can see a payment before its distribution has been recorded. */
export async function partner_display_for_list(
  by: "dist" | "donation",
  ids: string[],
  conn: DbOrTx = db
): Promise<Map<string, IDisplay>> {
  if (!ids.length) return new Map();
  const fields = { ...payment_fields, upusd: donations.upusd };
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
  return new Map(rows.map((row) => [row.id, partner_display(row, row.upusd)]));
}

/** Staff see the same contribution as the donor. A fund can record a
 * separate tip share for each distribution. */
export async function contribution_by_rev_log(
  rev_log_id: string,
  input: number
) {
  const [row] = await db
    .select({
      payment: payment_fields,
      upusd: donations.upusd,
      currency: donations.currency,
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
    const { coin, usd } = partner_display(row.payment, row.upusd);
    return { value: coin?.tip ?? input, usd: usd.tip };
  }
  if (is_fiat(row.currency) || snap(row.tip) !== snap(input)) return null;
  return {
    value: direct_coin_parts(row, row.currency).tip,
    usd: row.tip / row.upusd,
  };
}

/** whether the contribution row was shown on the partner payment that made
 * donation `donation_id`; null for any other donation */
export async function partner_contribution_row(
  donation_id: string
): Promise<boolean | null> {
  return (await partner_gift_get(donation_id))?.contribution_row ?? null;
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

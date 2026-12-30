import { eq, inArray } from "drizzle-orm";
import type { IAmount } from "@/donations";
import { in_usd, usd_rate } from "../../partner/money";
import { db } from "../db";
import { dists } from "../schema/dist";
import { donations } from "../schema/donation";
import { type IPartnerAmount, partner_payments } from "../schema/partner";
import { rev_logs } from "../schema/revenue";
import type { DbOrTx } from "./helpers";

export interface IPartnerGift {
  gift_url: string | null;
  contribution_row: boolean | null;
  currency: string;
  /** settled parts in `currency`'s minor units (crypto carries `arrival.amount`
   * in usd cents once settled, else `amount`) */
  parts: IPartnerAmount;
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
      currency: partner_payments.currency,
      amount: partner_payments.amount,
      arrival: partner_payments.arrival,
    })
    .from(partner_payments)
    .where(eq(partner_payments.donation_id, donation_id));
  if (!row) return null;
  return {
    gift_url: row.gift_url ?? null,
    contribution_row: row.row ?? row.offered.contribution_offered ?? null,
    currency: row.currency,
    parts: row.arrival?.amount ?? row.amount,
  };
}

/** the partner payment's settled parts in usd major units, matching what the
 * hosted site receives from the partner api */
export function partner_usd_parts(
  gift: Pick<IPartnerGift, "currency" | "parts">,
  upusd: number
): IAmount {
  const usd = in_usd(gift.parts, gift.currency, usd_rate(gift.currency, upusd));
  return {
    base: usd.gift / 100,
    tip: usd.contribution / 100,
    fee_allowance: (usd.gift_fee_cover + usd.contribution_fee_cover) / 100,
  };
}

/** the partner payment's settled usd parts for `dist_id`; null when the dist's
 * donation did not come from a partner site */
export async function partner_usd_by_dist(
  dist_id: string,
  conn: DbOrTx = db
): Promise<IAmount | null> {
  const parts = await partner_usd_for_list("dist", [dist_id], conn);
  return parts.get(dist_id) ?? null;
}

/** Fetch the settled cents for one page. A hosted gift can include a cent
 * left over after converting its fee cover and contribution separately. */
export async function partner_usd_for_list(
  by: "dist" | "donation",
  ids: string[],
  conn: DbOrTx = db
): Promise<Map<string, IAmount>> {
  if (!ids.length) return new Map();
  const key = by === "dist" ? dists.id : dists.donation_id;
  const rows = await conn
    .select({
      id: key,
      currency: partner_payments.currency,
      amount: partner_payments.amount,
      arrival: partner_payments.arrival,
      upusd: donations.upusd,
    })
    .from(dists)
    .innerJoin(donations, eq(donations.id, dists.donation_id))
    .innerJoin(
      partner_payments,
      eq(partner_payments.donation_id, dists.donation_id)
    )
    .where(inArray(key, ids));
  return new Map(
    rows.map((row) => [
      row.id,
      partner_usd_parts(
        { currency: row.currency, parts: row.arrival?.amount ?? row.amount },
        row.upusd
      ),
    ])
  );
}

/** the partner payment's settled usd parts for tip revenue log `rev_log_id`;
 * null when the log's donation did not come from a partner site */
export async function partner_usd_by_rev_log(
  rev_log_id: string,
  conn: DbOrTx = db
): Promise<IAmount | null> {
  const [row] = await conn
    .select({
      currency: partner_payments.currency,
      amount: partner_payments.amount,
      arrival: partner_payments.arrival,
      upusd: donations.upusd,
    })
    .from(rev_logs)
    .innerJoin(dists, eq(dists.id, rev_logs.donation_id))
    .innerJoin(donations, eq(donations.id, dists.donation_id))
    .innerJoin(
      partner_payments,
      eq(partner_payments.donation_id, dists.donation_id)
    )
    .where(eq(rev_logs.id, rev_log_id));
  if (!row) return null;
  return partner_usd_parts(
    { currency: row.currency, parts: row.arrival?.amount ?? row.amount },
    row.upusd
  );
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

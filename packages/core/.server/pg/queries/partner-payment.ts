import { eq } from "drizzle-orm";
import { db } from "../db";
import { partner_payments } from "../schema/partner";

/** whether the contribution row was shown on the partner payment that made
 * donation `donation_id`; null for any other donation. a payment claimed
 * before the column existed still holds the answer in its attribution, so
 * that is read when the column is null */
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

import { eq } from "drizzle-orm";
import { db } from "../db";
import { partner_payments } from "../schema/partner";

/** whether the contribution row was shown on the partner payment that made
 * donation `donation_id`; null for any other donation, and for a partner
 * payment from before the flag was recorded */
export async function partner_contribution_row(
  donation_id: string
): Promise<boolean | null> {
  const [row] = await db
    .select({ row: partner_payments.contribution_row })
    .from(partner_payments)
    .where(eq(partner_payments.donation_id, donation_id));
  return row?.row ?? null;
}

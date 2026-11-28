import { asc, eq, sql } from "drizzle-orm";
import { mint_key } from "$/partner/keys";
import type { DbOrTx } from "$/pg/queries/helpers";
import { partner_events, partner_payments } from "$/pg/schema/partner";
import type { TestDb } from "$/pg/test-utils/pglite";

type Db = TestDb["db"];

/** a partner site's tenant for `npo_id` and its payment for `donation_id`:
 * what makes the donation a partner's, so its changes write events. the
 * parts sum to $100.00 */
export async function seed_partner(
  db: Db,
  p: { npo_id: number; donation_id: string; gift_id?: string }
) {
  await mint_key(db as unknown as DbOrTx, {
    npo_id: p.npo_id,
    minted_by: null,
  });
  await db.insert(partner_payments).values({
    npo_id: p.npo_id,
    gift_id: p.gift_id ?? `gift-${p.donation_id}`,
    fingerprint: "fp",
    method: "card",
    currency: "USD",
    amount: {
      gift: 9000,
      gift_fee_cover: 500,
      contribution: 400,
      contribution_fee_cover: 100,
    },
    attribution: {
      form: { id: "form-1", name: "Spring appeal" },
      contribution_offered: true,
      deployment_origin: "https://partner.example",
    },
    donation_id: p.donation_id,
  });
}

/** runs `fn` with the event table out of reach, so every event write fails
 * inside the caller's transaction, then puts it back */
export async function with_events_broken<T>(db: Db, fn: () => Promise<T>) {
  await db.execute(
    sql`alter table partner_events rename to partner_events_off`
  );
  try {
    return await fn();
  } finally {
    await db.execute(
      sql`alter table partner_events_off rename to partner_events`
    );
  }
}

/** the tenant's events, oldest first */
export const events_of = (db: Db, npo_id: number) =>
  db
    .select({
      type: partner_events.type,
      ref: partner_events.ref,
      data: partner_events.data,
    })
    .from(partner_events)
    .where(eq(partner_events.npo_id, npo_id))
    .orderBy(asc(partner_events.seq));

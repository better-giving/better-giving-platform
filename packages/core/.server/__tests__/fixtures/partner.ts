import { asc, eq, sql } from "drizzle-orm";
import { mint_key } from "$/partner/keys";
import type { DbOrTx } from "$/pg/queries/helpers";
import { donations } from "$/pg/schema/donation";
import {
  type IPartnerAmount,
  type IPartnerArrival,
  partner_events,
  partner_payments,
  partner_recurring,
} from "$/pg/schema/partner";
import type { TestDb } from "$/pg/test-utils/pglite";

type Db = TestDb["db"];

/** a partner site's tenant for `npo_id` and its payment for `donation_id`:
 * what makes the donation a partner's, so its changes write events. by
 * default the parts sum to $100.00 */
export async function seed_partner(
  db: Db,
  p: {
    npo_id: number;
    donation_id: string;
    gift_id?: string;
    method?: string;
    currency?: string;
    amount?: IPartnerAmount;
    arrival?: IPartnerArrival;
  }
) {
  await mint_key(db as unknown as DbOrTx, {
    npo_id: p.npo_id,
    minted_by: null,
  });
  await db.insert(partner_payments).values({
    npo_id: p.npo_id,
    gift_id: p.gift_id ?? `gift-${p.donation_id}`,
    fingerprint: "fp",
    method: p.method ?? "card",
    currency: p.currency ?? "USD",
    arrival: p.arrival,
    amount: p.amount ?? {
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

/** `seed_partner`, with the payment made the plan of a monthly recurring
 * gift whose order is `donation_id`. answers the recurring gift's id */
export async function seed_partner_recurring(
  db: Db,
  p: { npo_id: number; donation_id: string; token?: string }
): Promise<string> {
  const id = `rec_${p.donation_id}`;
  const gift_id = `gift-${p.donation_id}`;
  // a paypal gift's token is its subscription, which is its customer too
  const paypal = p.token?.startsWith("I-");
  const customer_id = paypal ? p.token! : "cus_1";
  await seed_partner(db, { ...p, gift_id });
  // a recorded payment names a donation that exists
  await db
    .insert(donations)
    .values({
      id: p.donation_id,
      upusd: 1,
      status: "intent",
      amount_base: 100,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "monthly",
      source: "partner-api",
      via: "stripe",
    })
    .onConflictDoNothing();
  await db
    .update(partner_payments)
    .set({
      recurring_id: id,
      response: {
        id,
        customer_id,
        state: "pending",
        started_at: "2026-11-01T00:00:00.000Z",
        client: {
          provider: paypal ? "paypal" : "stripe",
          token: p.token ?? "seti_1_secret_x",
        },
      },
    })
    .where(eq(partner_payments.donation_id, p.donation_id));
  await db.insert(partner_recurring).values({
    id,
    npo_id: p.npo_id,
    gift_id,
    order_id: p.donation_id,
    interval: "monthly",
    donor_page_url: "https://partner.example/donor",
    customer_id,
  });
  return id;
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

import { eq, ne, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { user } from "$/pg/schema/auth";
import { campaign_members, campaigns } from "$/pg/schema/campaign";
import { currency_rates } from "$/pg/schema/country";
import { dists } from "$/pg/schema/dist";
import {
  donation_donors,
  donation_recipients,
  donation_settlements,
  donations,
} from "$/pg/schema/donation";
import { npos } from "$/pg/schema/npo";
import { rev_logs } from "$/pg/schema/revenue";
import { subscriptions } from "$/pg/schema/subscription";
import type { TestDb } from "$/pg/test-utils/pglite";

// --- mocks (hoisted) ---

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const real = test_db.current?.db;
        if (!real) throw new Error("test_db not initialized");
        return (real as any)[prop];
      },
    }
  ),
}));

// the donation rows, the settlement records and the branch decision between
// them all run against real postgres: what a redelivery must not do is write a
// second row, and only the db can show that.
const stripe = vi.hoisted(() => ({
  paymentIntents: { retrieve: vi.fn() },
  paymentMethods: { retrieve: vi.fn() },
  invoicePayments: { list: vi.fn() },
}));
vi.mock("$/kit/stripe", () => ({ stripe }));

// enqueue is a live qstash call whose client needs credentials this suite has
// none of. the dist, npo credit and payout a duplicate would mint are all
// downstream of these msgs, so handing them over twice is the observable fault.
const enqueue = vi.hoisted(() => vi.fn(async (..._msgs: unknown[]) => {}));
// partner events are pushed through `schedule` once the settle commits
const schedule = vi.hoisted(() => vi.fn(async (..._msgs: unknown[]) => {}));
vi.mock("$/kit/queue", () => ({ enqueue, schedule }));
// a recurring gift's first failed attempt mails the donor
vi.mock("$/email", () => ({ send_email: vi.fn(async () => {}) }));

// --- imports (after mocks) ---

import { seed_nav_log } from "#/__tests__/fixtures/settlement";
import { settle_donation } from "#/routes/api.q-handler.$event/settle-donation";
import type { IAmount } from "@/donations";
import {
  events_of,
  seed_partner,
  seed_partner_recurring,
  with_events_broken,
} from "$/__tests__/fixtures/partner";
import { emit_reversal_event } from "$/partner/payment-events";
import { reconcile_events } from "$/partner/reconcile";
import {
  type IPartnerFailedAttempt,
  partner_payments,
  partner_recurring,
} from "$/pg/schema/partner";
import { create_test_db } from "$/pg/test-utils/pglite";
import { build_receipts } from "$/receipt";
import { handle_intent_failed } from "./intent-failed";
import { handle_intent_succeeded } from "./intent-suceeded";

// --- setup ---

const ORDER_ID = "order-1";
const SUBS_ID = "sub_1";
const INVOICE_DATE = 1767225600; // 2026-01-01T00:00:00Z
// later than the PaymentIntent: the donor pays after checkout opens
const CHARGE_AT = 1767300000; // 2026-01-01T20:40:00Z
// every donor here names an employer, so `don-match` is queued whenever the
// handler decides the charge is eligible for one. without it the match
// decision is unobservable — settle_msgs drops the msg on an empty name and
// every path looks identical no matter which way the flag went.
const EMPLOYER = "Northwind Traders";
const DIST_RECEIPT = ["don-sttl-dist", "don-sttl-receipt"];
const DIST_RECEIPT_MATCH = [...DIST_RECEIPT, "don-match"];

let npo_id: number;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  const db = test_db.current!.db;
  await db.execute(
    sql`truncate table dists, payouts, rev_logs, nav_logs cascade`
  );
  await db.delete(donation_settlements);
  await db.delete(donation_donors);
  await db.delete(donation_recipients);
  await db.delete(partner_payments);
  await db.delete(currency_rates);
  await db.delete(donations);
  await db.delete(subscriptions);
  await db.delete(campaign_members);
  await db.delete(campaigns);
  await db.delete(npos);
  await db.delete(user);

  const [npo] = await db
    .insert(npos)
    .values({
      registration_number: "EIN-STRIPE-REBILL",
      name: "Freegan Food Foundation",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
    })
    .returning();
  npo_id = npo!.id;

  stripe.paymentIntents.retrieve.mockResolvedValue({
    latest_charge: {
      created: CHARGE_AT,
      balance_transaction: { net: 9500, fee: 500 },
    },
  });
  stripe.paymentMethods.retrieve.mockResolvedValue({ type: "card" });
  stripe.invoicePayments.list.mockResolvedValue({
    data: [
      {
        invoice: {
          created: INVOICE_DATE,
          deleted: false,
          // the period this invoice pays for ends 2026-02-01
          lines: { data: [{ period: { end: 1769904000 } }] },
          parent: {
            subscription_details: {
              metadata: { order_id: ORDER_ID },
              subscription: SUBS_ID,
            },
          },
        },
      },
    ],
  });
});

/** the order row before any charge cleared */
async function seed_confirmed_order(o: { frequency?: string } = {}) {
  const db = test_db.current!.db;
  await db.insert(donations).values({
    id: ORDER_ID,
    upusd: 1,
    status: "confirmed",
    amount_base: 100,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: (o.frequency ?? "one-time") as any,
    source: "bg-marketplace",
    via: "stripe:card",
  });
  await db.insert(donation_recipients).values({
    donation_id: ORDER_ID,
    npo_id,
    name: "Freegan Food Foundation",
    type: "npo",
  });
  await db.insert(donation_donors).values({
    donation_id: ORDER_ID,
    email: "donor@test.com",
    name: "Ada Lovelace",
    company_name: EMPLOYER,
  });
}

/** the row donations.subscription_id points at */
async function seed_subscription() {
  await test_db.current!.db.insert(subscriptions).values({
    id: SUBS_ID,
    interval: "month",
    interval_count: 1,
    next_billing: "2026-02-01T00:00:00.000Z",
    amount: 100,
    amount_usd: 100,
    currency: "USD",
    product_id: "prod_1",
    to_npo_id: npo_id,
    to_name: "Freegan Food Foundation",
    platform: "stripe",
    status: "active",
    from_id: "donor@test.com",
    created_at: "2025-12-01T00:00:00.000Z",
    updated_at: "2025-12-01T00:00:00.000Z",
  });
}

/** the subscription's original donation, already settled once */
async function seed_settled_order(
  o: { amount?: IAmount; currency?: string; upusd?: number } = {}
) {
  const amount = o.amount ?? { base: 100, tip: 0, fee_allowance: 0 };
  const db = test_db.current!.db;
  await db.insert(subscriptions).values({
    id: SUBS_ID,
    interval: "month",
    interval_count: 1,
    next_billing: "2026-02-01T00:00:00.000Z",
    amount: 100,
    amount_usd: 100,
    currency: "USD",
    product_id: "prod_1",
    to_npo_id: npo_id,
    to_name: "Freegan Food Foundation",
    platform: "stripe",
    status: "active",
    from_id: "donor@test.com",
    created_at: "2025-12-01T00:00:00.000Z",
    updated_at: "2025-12-01T00:00:00.000Z",
  });
  await db.insert(donations).values({
    id: ORDER_ID,
    upusd: o.upusd ?? 1,
    status: "settled",
    amount_base: amount.base,
    amount_tip: amount.tip,
    amount_fee_allowance: amount.fee_allowance,
    currency: o.currency ?? "USD",
    frequency: "monthly",
    source: "bg-marketplace",
    via: "stripe:card",
    subscription_id: SUBS_ID,
  });
  await db.insert(donation_recipients).values({
    donation_id: ORDER_ID,
    npo_id,
    name: "Freegan Food Foundation",
    type: "npo",
  });
  await db.insert(donation_donors).values({
    donation_id: ORDER_ID,
    email: "donor@test.com",
    name: "Ada Lovelace",
    company_name: EMPLOYER,
  });
  await db.insert(donation_settlements).values({
    donation_id: ORDER_ID,
    sttl_id: "pi_first",
    date: "2025-12-01T00:00:00.000Z",
    currency: "USD",
    net: 95,
    fee: 5,
  });
}

/** empty metadata routes the handler through the invoice lookup. `charged` is
 * in the currency's smallest unit; the default is the seeded order's total */
const intent = (id: string, charged = 10_000, currency = "usd") => ({
  object: {
    id,
    created: INVOICE_DATE,
    payment_method: "pm_1",
    amount_received: charged,
    currency,
    metadata: {},
  },
});

/** metadata carrying an order_id is what marks an intent one-time */
const onetime_intent = (id: string) => ({
  object: {
    id,
    created: INVOICE_DATE,
    payment_method: "pm_1",
    metadata: { order_id: ORDER_ID },
  },
});

const kinds_of = (call: unknown[]) => call.map((m: any) => m.id);

const all_donations = () => test_db.current!.db.select().from(donations);
const settlements_for = (sttl_id: string) =>
  test_db
    .current!.db.select()
    .from(donation_settlements)
    .where(eq(donation_settlements.sttl_id, sttl_id));

describe("handle_intent_succeeded - rebill redelivery", () => {
  test("a redelivered rebill intent writes one donation, not two", async () => {
    await seed_settled_order();

    await handle_intent_succeeded(intent("pi_rebill") as any);
    await handle_intent_succeeded(intent("pi_rebill") as any);

    // the order row plus exactly one rebill clone. a second clone is a second
    // dist, a second npo credit and a second payout for one charge.
    const rows = await all_donations();
    expect(rows).toHaveLength(2);
    expect(await settlements_for("pi_rebill")).toHaveLength(1);
  });

  test("a redelivered rebill intent re-queues the same msgs rather than dropping them", async () => {
    await seed_settled_order();

    await handle_intent_succeeded(intent("pi_rebill") as any);
    await handle_intent_succeeded(intent("pi_rebill") as any);

    // every kind here absorbs a duplicate downstream — dist on
    // unique(donation_id,to_id), the receipt on its claim — so re-queueing
    // costs nothing, while dropping costs the donation its dist and receipt
    // whenever the first enqueue was what failed.
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(kinds_of(enqueue.mock.calls[0]!)).toEqual(
      kinds_of(enqueue.mock.calls[1]!)
    );
  });

  test("a rebill recovery never queues an employer filing pack", async () => {
    await seed_settled_order();

    await handle_intent_succeeded(intent("pi_rebill") as any);
    await handle_intent_succeeded(intent("pi_rebill") as any);

    // the settlement lands on a clone, not the order row, which is what marks
    // this a rebill — and rebills are excluded from employer matching. get the
    // test wrong and every monthly subscriber who named an employer is mailed
    // a filing pack every month, with `don-match` retrying until it lands.
    expect(kinds_of(enqueue.mock.calls[0]!)).toEqual(DIST_RECEIPT);
    expect(kinds_of(enqueue.mock.calls[1]!)).toEqual(DIST_RECEIPT);
  });

  test("a redelivery re-queues the msgs a failed enqueue never sent", async () => {
    await seed_settled_order();

    // the tx has committed by the time enqueue runs. a qstash 5xx or a
    // function timeout here leaves a settled donation with no dist row, no npo
    // credit, no payout and no receipt — and the redelivery below is the only
    // thing that can still fix it.
    enqueue.mockRejectedValueOnce(new Error("qstash unavailable"));
    await expect(
      handle_intent_succeeded(intent("pi_rebill") as any)
    ).rejects.toThrow("qstash unavailable");

    await handle_intent_succeeded(intent("pi_rebill") as any);

    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(kinds_of(enqueue.mock.calls[1]!)).toEqual(DIST_RECEIPT);
    // and still only one rebill row for the one charge
    expect(await all_donations()).toHaveLength(2);
    expect(await settlements_for("pi_rebill")).toHaveLength(1);
  });
});

/** settles one renewal through to its dist and receipt */
async function renew(charged: number, currency = "usd") {
  const db = test_db.current!.db;
  const { id } = await handle_intent_succeeded(
    intent("pi_rebill", charged, currency) as any
  );
  const [row] = await db.select().from(donations).where(eq(donations.id, id));
  const [dist_msg, receipt_msg] = enqueue.mock.calls[0] as any[];
  await seed_nav_log(db, "2025-12-01T00:00:00.000Z");
  await settle_donation(db as any, dist_msg.payload);
  const [dist] = await db.select().from(dists);
  const [receipt] = await build_receipts(receipt_msg.payload, {
    first_name: "Ada",
    full_name: "Ada Lovelace",
    address: "",
  });
  const recorded: IAmount = {
    base: row!.amount_base,
    tip: row!.amount_tip,
    fee_allowance: row!.amount_fee_allowance,
  };
  return { id, recorded, dist: dist!, receipt: receipt! };
}

describe("handle_intent_succeeded - a rebill is recorded at what it charged", () => {
  // some subscriptions bill their order's total in whole units, without the cents
  test("a covered fee: the gift and receipt total the charge, and the nonprofit is credited the charged gift", async () => {
    await seed_settled_order({
      amount: { base: 100, tip: 0, fee_allowance: 3.36 },
    });
    stripe.paymentIntents.retrieve.mockResolvedValue({
      latest_charge: {
        created: CHARGE_AT,
        balance_transaction: { net: 9971, fee: 329 },
      },
    });

    const { recorded, dist, receipt } = await renew(10_300);

    expect(recorded).toEqual({ base: 99.65, tip: 0, fee_allowance: 3.35 });
    // the donor covered the fee, so the nonprofit is credited the whole gift
    expect(dist.amount).toBeCloseTo(99.65, 10);
    expect(dist.net).toBeCloseTo(99.65, 10);
    expect(receipt.amount.value).toBe(103);
    expect(receipt.lines.map((l) => l.amount.value)).toEqual([99.65, 3.35]);
  });

  test.each([
    // no smaller unit than the yen: 1036.6 bills 1037, rounded half up
    ["jpy", 150, { base: 1000, tip: 0, fee_allowance: 36.6 }, 1037],
    // stripe counts hundredths of a forint, which shows no smaller unit
    ["huf", 300, { base: 3000, tip: 0, fee_allowance: 109.8 }, 311_000],
  ] as const)(
    "a %s gift billed its total at the currency's precision keeps the order's amounts",
    async (currency, upusd, amount, charged) => {
      await seed_settled_order({
        amount,
        currency: currency.toUpperCase(),
        upusd,
      });

      const { recorded } = await renew(charged, currency);

      expect(recorded).toEqual(amount);
    }
  );
});

describe("handle_intent_succeeded - one-time redelivery", () => {
  test("a redelivered one-time intent settles once and re-queues its msgs", async () => {
    await seed_confirmed_order();

    await handle_intent_succeeded(onetime_intent("pi_onetime") as any);
    await handle_intent_succeeded(onetime_intent("pi_onetime") as any);

    const rows = await all_donations();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("settled");
    const [sttl] = await settlements_for("pi_onetime");
    expect(sttl?.date).toBe(new Date(CHARGE_AT * 1000).toISOString());
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(kinds_of(enqueue.mock.calls[1]!)).toEqual(
      kinds_of(enqueue.mock.calls[0]!)
    );
  });

  test("a one-time recovery still queues the filing pack", async () => {
    await seed_confirmed_order();

    await handle_intent_succeeded(onetime_intent("pi_onetime") as any);
    await handle_intent_succeeded(onetime_intent("pi_onetime") as any);

    // the settlement is on the order row itself — the charge that opened the
    // donation, which is exactly the one employer matching is for. a recovery
    // that dropped it would cost the donor the pack whenever the first
    // delivery's enqueue was what failed.
    expect(kinds_of(enqueue.mock.calls[0]!)).toEqual(DIST_RECEIPT_MATCH);
    expect(kinds_of(enqueue.mock.calls[1]!)).toEqual(DIST_RECEIPT_MATCH);
  });
});

describe("handle_intent_succeeded - first-recurring redelivery", () => {
  test("a redelivered first invoice does not clone the order into a rebill", async () => {
    await seed_confirmed_order({ frequency: "monthly" });
    await seed_subscription();

    await handle_intent_succeeded(intent("pi_first") as any);
    // the first delivery set prior.settlement, which is what the rebill branch
    // keys off — without the guard the redelivery reads it as month two
    await handle_intent_succeeded(intent("pi_first") as any);

    const rows = await all_donations();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.subscription_id).toBe(SUBS_ID);
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  test("a first-recurring recovery still queues the filing pack", async () => {
    await seed_confirmed_order({ frequency: "monthly" });
    await seed_subscription();

    await handle_intent_succeeded(intent("pi_first") as any);
    await handle_intent_succeeded(intent("pi_first") as any);

    // the charge that opened the subscription is the one that earns the pack;
    // the months after it are rebills and get none. the recovery has to tell
    // the two apart from the row it re-reads, and this is the side that must
    // not lose it.
    expect(kinds_of(enqueue.mock.calls[0]!)).toEqual(DIST_RECEIPT_MATCH);
    expect(kinds_of(enqueue.mock.calls[1]!)).toEqual(DIST_RECEIPT_MATCH);
  });
});

describe("handle_intent_succeeded - recovery onto a reversed donation", () => {
  test("a redelivery after a refund re-queues nothing", async () => {
    await seed_confirmed_order();
    await handle_intent_succeeded(onetime_intent("pi_onetime") as any);

    // the donor got the money back between the two deliveries. the settle
    // path refuses to write over a reversed donation; the recovery path has
    // to refuse the same thing, or the redelivery hands the npo a dist and
    // the donor a receipt for a gift that no longer exists.
    await test_db
      .current!.db.update(donations)
      .set({ status: "refunded" })
      .where(eq(donations.id, ORDER_ID));

    await handle_intent_succeeded(onetime_intent("pi_onetime") as any);

    expect(enqueue).toHaveBeenCalledOnce();
  });

  test("a rebill clone a refund reversed is not re-queued either", async () => {
    await seed_settled_order();
    await handle_intent_succeeded(intent("pi_rebill") as any);

    // the clone is the row this charge settled, so it is the one whose status
    // decides — the order row it was cloned from says nothing about it.
    await test_db
      .current!.db.update(donations)
      .set({ status: "refunded" })
      .where(ne(donations.id, ORDER_ID));

    await handle_intent_succeeded(intent("pi_rebill") as any);

    expect(enqueue).toHaveBeenCalledOnce();
  });
});

describe("handle_intent_succeeded - campaign attribution", () => {
  const ON_GIFT = "11111111-1111-4111-8111-111111111111";
  const ON_SUB = "22222222-2222-4222-8222-222222222222";

  test("a rebill copies campaign_id from the prior donation, not the subscription", async () => {
    const db = test_db.current!.db;
    await db.insert(user).values({
      id: "user-rebill",
      name: "Ada Admin",
      email: "ada-rebill@test.com",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      first_name: "Ada",
      last_name: "Admin",
    });
    await db.insert(campaigns).values([
      {
        id: ON_GIFT,
        owner_npo_id: npo_id,
        creator_id: "user-rebill",
        name: "Gift",
        slug: "gift",
        description_pt: "[]",
      },
      {
        id: ON_SUB,
        owner_npo_id: npo_id,
        creator_id: "user-rebill",
        name: "Sub",
        slug: "sub",
        description_pt: "[]",
      },
    ]);
    await db.insert(campaign_members).values([
      { campaign_id: ON_GIFT, npo_id },
      { campaign_id: ON_SUB, npo_id },
    ]);
    await seed_settled_order();
    await db
      .update(donations)
      .set({ campaign_id: ON_GIFT })
      .where(eq(donations.id, ORDER_ID));
    await db
      .update(subscriptions)
      .set({ campaign_id: ON_SUB })
      .where(eq(subscriptions.id, SUBS_ID));

    await handle_intent_succeeded(intent("pi_rebill") as any);

    const rows = await all_donations();
    const clone = rows.find((r) => r.id !== ORDER_ID);
    expect(clone?.campaign_id).toBe(ON_GIFT);
    const [sub] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.id, SUBS_ID));
    expect(sub?.campaign_id).toBe(ON_SUB);
  });
});

describe("handle_intent_succeeded - partner events", () => {
  test("a partner's one-time settle writes one payment.settled and pushes it", async () => {
    await seed_confirmed_order();
    await seed_partner(test_db.current!.db, { npo_id, donation_id: ORDER_ID });

    await handle_intent_succeeded(onetime_intent("pi_partner") as any);

    const events = await events_of(test_db.current!.db, npo_id);
    expect(events).toEqual([
      expect.objectContaining({
        type: "payment.settled",
        data: expect.objectContaining({
          id: ORDER_ID,
          gift_id: `gift-${ORDER_ID}`,
          status: "succeeded",
        }),
      }),
    ]);
    expect(schedule).toHaveBeenCalledOnce();
    expect(kinds_of(schedule.mock.calls[0]!)).toEqual(["partner-event"]);
  });

  test("a redelivered settle adds no second event", async () => {
    await seed_confirmed_order();
    await seed_partner(test_db.current!.db, { npo_id, donation_id: ORDER_ID });

    await handle_intent_succeeded(onetime_intent("pi_partner") as any);
    await handle_intent_succeeded(onetime_intent("pi_partner") as any);

    expect(await events_of(test_db.current!.db, npo_id)).toHaveLength(1);
    expect(schedule).toHaveBeenCalledOnce();
  });

  test("a donation that is not a partner's writes and pushes nothing", async () => {
    await seed_confirmed_order();

    await handle_intent_succeeded(onetime_intent("pi_plain") as any);

    expect(await events_of(test_db.current!.db, npo_id)).toEqual([]);
    expect(schedule).not.toHaveBeenCalled();
    const [row] = await all_donations();
    expect(row!.status).toBe("settled");
  });

  test("an event that can't be written leaves the settle committed", async () => {
    await seed_confirmed_order();
    await seed_partner(test_db.current!.db, { npo_id, donation_id: ORDER_ID });
    // the event store unreachable: its write fails inside the transaction
    await with_events_broken(test_db.current!.db, () =>
      handle_intent_succeeded(onetime_intent("pi_partner") as any)
    );

    const [row] = await all_donations();
    expect(row!.status).toBe("settled");
    expect(await settlements_for("pi_partner")).toHaveLength(1);
    expect(kinds_of(enqueue.mock.calls[0]!)).toEqual(
      expect.arrayContaining(DIST_RECEIPT)
    );
  });

  test("a settle whose event write failed is written later by the partner sweep, once", async () => {
    await seed_confirmed_order();
    await seed_partner(test_db.current!.db, { npo_id, donation_id: ORDER_ID });
    await with_events_broken(test_db.current!.db, () =>
      handle_intent_succeeded(onetime_intent("pi_partner") as any)
    );
    expect(await events_of(test_db.current!.db, npo_id)).toEqual([]);

    await reconcile_events(test_db.current!.db as never);
    await reconcile_events(test_db.current!.db as never);

    expect(await events_of(test_db.current!.db, npo_id)).toEqual([
      expect.objectContaining({ type: "payment.settled" }),
    ]);
  });

  test("a recurring partner gift's first charge settles with the event store down, writes no event, and the sweep writes none", async () => {
    await seed_confirmed_order({ frequency: "monthly" });
    await seed_subscription();
    await seed_partner(test_db.current!.db, { npo_id, donation_id: ORDER_ID });

    await with_events_broken(test_db.current!.db, () =>
      handle_intent_succeeded(intent("pi_first") as any)
    );
    await reconcile_events(test_db.current!.db as never);

    const [row] = await all_donations();
    expect(row!.status).toBe("settled");
    expect(await events_of(test_db.current!.db, npo_id)).toEqual([]);
  });

  // the store is intact here, so an emit the handler should not make would
  // show: a recurring gift's first charge is the sweep's to report, not the
  // handler's
  test("a recurring partner gift's first charge writes and pushes no event with the store intact", async () => {
    await seed_confirmed_order({ frequency: "monthly" });
    await seed_subscription();
    await seed_partner(test_db.current!.db, { npo_id, donation_id: ORDER_ID });

    await handle_intent_succeeded(intent("pi_first") as any);

    const [row] = await all_donations();
    expect(row!.status).toBe("settled");
    expect(await events_of(test_db.current!.db, npo_id)).toEqual([]);
    expect(schedule).not.toHaveBeenCalled();
  });

  // stripe's delivery order is not ours: the bounce is told first, the settle
  // after, each under its own dedupe key
  test("a bank bounce then a success for the same order tells the partner failed, then settled", async () => {
    await seed_confirmed_order();
    await seed_partner(test_db.current!.db, { npo_id, donation_id: ORDER_ID });

    await handle_intent_failed({
      id: "evt_failed",
      request: { id: null, idempotency_key: null },
      data: {
        object: {
          id: "pi_bounced",
          metadata: { order_id: ORDER_ID },
          last_payment_error: {
            type: "card_error",
            message: "Account closed",
            payment_method: { type: "us_bank_account" },
          },
        },
      },
    } as any);
    expect((await all_donations())[0]!.status).toBe("failed");
    await handle_intent_succeeded(onetime_intent("pi_retry") as any);

    expect((await all_donations())[0]!.status).toBe("settled");
    expect(
      (await events_of(test_db.current!.db, npo_id)).map((e) => e.type)
    ).toEqual(["payment.failed", "payment.settled"]);
  });

  // the live read for the recurring test above: the same fixture, store and
  // sweep with a one-time gift, which the sweep does write
  test("a one-time partner gift's first charge settles with the event store down, and the sweep writes its event", async () => {
    await seed_confirmed_order({ frequency: "one-time" });
    await seed_partner(test_db.current!.db, { npo_id, donation_id: ORDER_ID });

    await with_events_broken(test_db.current!.db, () =>
      handle_intent_succeeded(onetime_intent("pi_first") as any)
    );
    const [row] = await all_donations();
    expect(row!.status).toBe("settled");
    expect(await events_of(test_db.current!.db, npo_id)).toEqual([]);

    await reconcile_events(test_db.current!.db as never);

    expect(await events_of(test_db.current!.db, npo_id)).toEqual([
      expect.objectContaining({ type: "payment.settled" }),
    ]);
  });

  test("a queue outage on the settle still pushes the committed event", async () => {
    await seed_confirmed_order();
    await seed_partner(test_db.current!.db, { npo_id, donation_id: ORDER_ID });
    enqueue.mockRejectedValueOnce(new Error("qstash 503"));

    await expect(
      handle_intent_succeeded(onetime_intent("pi_partner") as any)
    ).rejects.toThrow("qstash 503");

    expect(schedule).toHaveBeenCalledOnce();
    expect(kinds_of(schedule.mock.calls[0]!)).toEqual(["partner-event"]);
  });

  test("a redelivery writes the payment.settled the settling delivery lost", async () => {
    await seed_confirmed_order();
    await seed_partner(test_db.current!.db, { npo_id, donation_id: ORDER_ID });
    await with_events_broken(test_db.current!.db, () =>
      handle_intent_succeeded(onetime_intent("pi_partner") as any)
    );
    expect(await events_of(test_db.current!.db, npo_id)).toEqual([]);

    await handle_intent_succeeded(onetime_intent("pi_partner") as any);

    expect(await events_of(test_db.current!.db, npo_id)).toEqual([
      expect.objectContaining({ type: "payment.settled" }),
    ]);
    expect(schedule).toHaveBeenCalledOnce();
    expect(kinds_of(schedule.mock.calls[0]!)).toEqual(["partner-event"]);
  });
});

describe("handle_intent_succeeded - partner recurring gifts", () => {
  test("a partner recurring gift's first charge writes recurring.charged, never payment.settled, and turns the gift active", async () => {
    await seed_confirmed_order({ frequency: "monthly" });
    await seed_subscription();
    const rec_id = await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });

    await handle_intent_succeeded(intent("pi_first") as any);
    // a redelivery writes no second event
    await handle_intent_succeeded(intent("pi_first") as any);

    const events = await events_of(test_db.current!.db, npo_id);
    expect(events.map((e) => e.type)).toEqual(["recurring.charged"]);
    expect(events[0]!.data).toMatchObject({
      recurring: {
        id: rec_id,
        state: "active",
        latest_payment_id: ORDER_ID,
        next_charge_at: "2026-02-01T00:00:00.000Z",
      },
      payment: {
        id: ORDER_ID,
        recurring_id: rec_id,
        status: "succeeded",
        occurred_at: "2026-01-01T00:00:00.000Z",
      },
    });
    expect(kinds_of(schedule.mock.calls[0]!)).toEqual(["partner-event"]);
  });

  test("a first charge stripe resends after its recurring.charged was pruned writes no second one", async () => {
    const pg = test_db.current!.db;
    await seed_confirmed_order({ frequency: "monthly" });
    await seed_subscription();
    await seed_partner_recurring(pg, { npo_id, donation_id: ORDER_ID });
    await handle_intent_succeeded(intent("pi_first") as any);
    expect(await events_of(pg, npo_id)).toHaveLength(1);
    // what the retention sweep leaves of a collection 100 days on
    await pg.execute(
      sql`update partner_payments set created_at = now() - interval '100 days'`
    );
    await pg.execute(sql`delete from partner_events`);

    await handle_intent_succeeded(intent("pi_first") as any);

    expect(await events_of(pg, npo_id)).toEqual([]);
  });

  test("a rebill writes recurring.charged for the collection's own payment, which reads back under the gift", async () => {
    await seed_settled_order();
    const rec_id = await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });

    const { id } = await handle_intent_succeeded(intent("pi_rebill") as any);

    expect(id).not.toBe(ORDER_ID);
    const events = await events_of(test_db.current!.db, npo_id);
    expect(events.map((e) => e.type)).toEqual(["recurring.charged"]);
    expect(events[0]!.data).toMatchObject({
      recurring: { id: rec_id, latest_payment_id: id },
      payment: {
        id,
        gift_id: `gift-${ORDER_ID}`,
        recurring_id: rec_id,
        status: "succeeded",
      },
    });
  });

  // the rates a month later; by default EUR's is 0.94, against 0.93423 on the order
  const later_rate = (rates: Record<string, number> = { USD: 1, EUR: 0.94 }) =>
    test_db
      .current!.db.insert(currency_rates)
      .values({ base_currency: "USD", rates });
  const order_in_eur = () =>
    seed_settled_order({
      currency: "EUR",
      upusd: 0.93423,
      amount: { base: 90, tip: 4, fee_allowance: 6 },
    });

  test("a rebill in euro takes the rate of its own charge, and the order keeps its own", async () => {
    await order_in_eur();
    await later_rate();
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    await test_db.current!.db.update(partner_payments).set({ currency: "EUR" });

    // 100 euro, in the dollars stripe exchanged it for
    stripe.paymentIntents.retrieve.mockResolvedValue({
      latest_charge: {
        created: CHARGE_AT,
        balance_transaction: { net: 10_299, fee: 339 },
      },
    });

    const { id, dist } = await renew(10_000, "eur");

    const rows = await all_donations();
    expect(rows.find((r) => r.id === id)!.upusd).toBe(0.94);
    expect(rows.find((r) => r.id === ORDER_ID)!.upusd).toBe(0.93423);
    expect(await settlements_for("pi_rebill")).toMatchObject([
      { net: 102.99, fee: 3.39, currency: "USD" },
    ]);
    // 90 of the 100 euro, at 0.94 to the dollar
    expect(dist.amount_usd).toBeCloseTo(90 / 0.94, 4);
    const [tip] = await test_db
      .current!.db.select()
      .from(rev_logs)
      .where(eq(rev_logs.type, "tip"));
    expect(tip!.type_tip!.input_usd).toBeCloseTo(4 / 0.94, 4);
    // what stripe exchanged it for, less the contribution and the part of the
    // fee cover its fee didn't use
    expect(dist.net).toBeCloseTo(95.742, 3);
    expect(dist.fee_processing).toBeCloseTo(3.051, 3);
    expect(tip!.gross).toBeCloseTo(4.2552, 3);

    const events = await events_of(test_db.current!.db, npo_id);
    const [charged, updated] = events.map(
      (e) => (e.data.payment ?? e.data) as any
    );
    expect(events.map((e) => e.type)).toEqual([
      "recurring.charged",
      "payment.updated",
    ]);
    expect(charged).toMatchObject({
      id,
      currency: "EUR",
      amount: {
        gift: 9000,
        gift_fee_cover: 500,
        contribution: 400,
        contribution_fee_cover: 100,
      },
      usd_per_unit: "1.06382978723404",
      amount_usd: {
        gift: 9574,
        gift_fee_cover: 532,
        contribution: 426,
        contribution_fee_cover: 106,
      },
    });
    expect(updated).toMatchObject({
      id,
      usd_per_unit: "1.06382978723404",
      amount_usd: charged.amount_usd,
    });
    expect(Number(updated.net_usd)).toBeCloseTo(dist.net!, 6);
  });

  test("a rebill in a currency that lost its rate settles at the order's", async () => {
    await order_in_eur();
    await later_rate({ USD: 1 });
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });

    const { id } = await handle_intent_succeeded(
      intent("pi_rebill", 10_000, "eur") as any
    );

    const rows = await all_donations();
    expect(rows.find((r) => r.id === id)!.upusd).toBe(0.93423);
  });

  test("a rebill no partner site made keeps the order's rate", async () => {
    await order_in_eur();
    await later_rate();

    const { id } = await handle_intent_succeeded(
      intent("pi_rebill", 10_000, "eur") as any
    );

    const rows = await all_donations();
    expect(rows.find((r) => r.id === id)!.upusd).toBe(0.93423);
  });

  test("a failed collection writes recurring.failed per attempt, with its retry, and the gift keeps its state", async () => {
    await seed_settled_order();
    const rec_id = await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    const failing = (attempt_count: number) => ({
      data: [
        {
          invoice: {
            id: "in_1",
            attempt_count,
            next_payment_attempt: 1767830400, // 2026-01-08
            deleted: false,
            parent: {
              subscription_details: {
                metadata: { order_id: ORDER_ID },
                subscription: SUBS_ID,
              },
            },
          },
        },
      ],
    });
    const failed = (id: string) =>
      handle_intent_failed({
        id: `evt_${id}`,
        request: { id: null, idempotency_key: null },
        data: {
          object: {
            id,
            created: INVOICE_DATE,
            metadata: {},
            last_payment_error: {
              type: "card_error",
              message: "Card declined",
            },
          },
        },
      } as any);

    stripe.invoicePayments.list.mockResolvedValueOnce(failing(1));
    await failed("pi_try_1");
    stripe.invoicePayments.list.mockResolvedValueOnce(failing(2));
    await failed("pi_try_2");

    const events = await events_of(test_db.current!.db, npo_id);
    expect(events.map((e) => e.type)).toEqual([
      "recurring.failed",
      "recurring.failed",
    ]);
    expect(events[1]!.data).toMatchObject({
      id: rec_id,
      state: "pending",
      reason: "Card declined",
      failed_attempt: {
        attempt_key: "in_1",
        attempt_count: 2,
        next_retry_at: "2026-01-08T00:00:00.000Z",
        failed_at: expect.any(String),
        currency: "USD",
      },
    });
  });

  const failing_invoice = (attempt_count: number, status = "open") => ({
    data: [
      {
        invoice: {
          id: "in_1",
          status,
          attempt_count,
          next_payment_attempt: 1767830400,
          deleted: false,
          parent: {
            subscription_details: {
              metadata: { order_id: ORDER_ID },
              subscription: SUBS_ID,
            },
          },
        },
      },
    ],
  });
  const failed_attempt = (id: string, charge?: string) =>
    handle_intent_failed({
      id: `evt_${id}`,
      request: { id: null, idempotency_key: null },
      data: {
        object: {
          id,
          created: INVOICE_DATE,
          metadata: {},
          latest_charge: charge,
          last_payment_error: { type: "card_error", message: "Card declined" },
        },
      },
    } as any);
  const rec_row = async () =>
    (await test_db.current!.db.select().from(partner_recurring))[0]!;

  test("a failure delivered after its invoice was paid tells the partner nothing and leaves the gift clear", async () => {
    await seed_settled_order();
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    stripe.invoicePayments.list.mockResolvedValueOnce(
      failing_invoice(1, "paid")
    );

    await failed_attempt("pi_late");

    expect(await events_of(test_db.current!.db, npo_id)).toEqual([]);
    expect((await rec_row()).failed_attempt).toBeNull();
  });

  test("two attempts read late against the same invoice count are each told", async () => {
    await seed_settled_order();
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    // stripe retries the invoice on its intent: the charge names the attempt
    stripe.invoicePayments.list.mockResolvedValue(failing_invoice(2));

    await failed_attempt("pi_inv", "ch_1");
    await failed_attempt("pi_inv", "ch_2");
    await failed_attempt("pi_inv", "ch_2");

    const events = await events_of(test_db.current!.db, npo_id);
    expect(events.map((e) => e.type)).toEqual([
      "recurring.failed",
      "recurring.failed",
    ]);
  });

  test("a failure whose event write is lost throws, so stripe redelivers it", async () => {
    await seed_settled_order();
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    stripe.invoicePayments.list.mockResolvedValue(failing_invoice(1));

    await expect(
      with_events_broken(test_db.current!.db, () => failed_attempt("pi_x"))
    ).rejects.toThrow();

    await failed_attempt("pi_x");
    const events = await events_of(test_db.current!.db, npo_id);
    expect(events.map((e) => e.type)).toEqual(["recurring.failed"]);
  });

  test("an older collection settling late never moves the next charge or the latest payment back", async () => {
    await seed_settled_order();
    const rec_id = await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    await test_db
      .current!.db.update(partner_recurring)
      .set({
        latest_payment_id: "don-newer",
        next_charge_at: "2026-03-01T00:00:00.000Z",
      })
      .where(eq(partner_recurring.id, rec_id));

    // the invoice the default fixture settles pays for the period to 2026-02-01
    await handle_intent_succeeded(intent("pi_older") as any);

    expect(await rec_row()).toMatchObject({
      latest_payment_id: "don-newer",
      next_charge_at: "2026-03-01T00:00:00.000Z",
    });
  });

  /** a later collection, already settled and held as the gift's latest */
  async function seed_newer_collection() {
    const db = test_db.current!.db;
    const [order] = await db
      .select()
      .from(donations)
      .where(eq(donations.id, ORDER_ID));
    await db.insert(donations).values({ ...order!, id: "don-newer" });
    await db.insert(donation_settlements).values({
      donation_id: "don-newer",
      sttl_id: "pi_newer",
      date: "2026-02-01T00:00:00.000Z",
      currency: "USD",
      net: 95,
      fee: 5,
    });
  }
  const held_failure: IPartnerFailedAttempt = {
    attempt_key: "in_newer",
    attempt_count: 1,
    next_retry_at: null,
    failed_at: "2026-02-02T00:00:00.000Z",
    amount: {
      gift: 100,
      gift_fee_cover: 0,
      contribution: 0,
      contribution_fee_cover: 0,
    },
    currency: "USD",
  };

  test("an older collection settling late on an ended gift still reports, and moves nothing back", async () => {
    await seed_settled_order();
    const rec_id = await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    await seed_newer_collection();
    await test_db
      .current!.db.update(partner_recurring)
      .set({
        state: "ended",
        ended_at: "2026-02-10T00:00:00.000Z",
        end_reason: "canceled",
        latest_payment_id: "don-newer",
        failed_attempt: held_failure,
        next_charge_at: null,
      })
      .where(eq(partner_recurring.id, rec_id));

    const { id } = await handle_intent_succeeded(intent("pi_older") as any);

    expect(await rec_row()).toMatchObject({
      state: "ended",
      latest_payment_id: "don-newer",
      failed_attempt: held_failure,
      next_charge_at: null,
    });
    const events = await events_of(test_db.current!.db, npo_id);
    expect(events.map((e) => e.type)).toEqual(["recurring.charged"]);
    expect(events[0]!.data).toMatchObject({
      recurring: { id: rec_id, state: "ended", latest_payment_id: "don-newer" },
      payment: { id, recurring_id: rec_id, status: "succeeded" },
    });
  });

  test("an older collection naming no next charge moves nothing back", async () => {
    await seed_settled_order();
    const rec_id = await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    await seed_newer_collection();
    await test_db
      .current!.db.update(partner_recurring)
      .set({
        state: "active",
        latest_payment_id: "don-newer",
        failed_attempt: held_failure,
        next_charge_at: "2026-03-01T00:00:00.000Z",
      })
      .where(eq(partner_recurring.id, rec_id));
    stripe.invoicePayments.list.mockResolvedValue({
      data: [
        {
          invoice: {
            created: INVOICE_DATE,
            deleted: false,
            lines: { data: [] },
            parent: {
              subscription_details: {
                metadata: { order_id: ORDER_ID },
                subscription: SUBS_ID,
              },
            },
          },
        },
      ],
    });

    await handle_intent_succeeded(intent("pi_older") as any);

    expect(await rec_row()).toMatchObject({
      latest_payment_id: "don-newer",
      failed_attempt: held_failure,
      next_charge_at: "2026-03-01T00:00:00.000Z",
    });
  });

  test("a rebill whose recurring.charged write is lost keeps its settle, answers an error, and the redelivery writes the event once", async () => {
    await seed_settled_order();
    const rec_id = await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });

    await expect(
      with_events_broken(test_db.current!.db, () =>
        handle_intent_succeeded(intent("pi_rebill") as any)
      )
    ).rejects.toThrow(/recurring\.charged for .* was not written/);
    expect(await all_donations()).toHaveLength(2);
    expect(await events_of(test_db.current!.db, npo_id)).toEqual([]);
    // the gift's state commits with the settle, lost event or not
    const [clone] = await all_donations().then((rows) =>
      rows.filter((r) => r.id !== ORDER_ID)
    );
    const settled_gift = {
      state: "active",
      latest_payment_id: clone!.id,
      failed_attempt: null,
      next_charge_at: "2026-02-01T00:00:00.000Z",
    };
    expect(await rec_row()).toMatchObject(settled_gift);
    const clone_payments = () =>
      test_db
        .current!.db.select()
        .from(partner_payments)
        .where(eq(partner_payments.donation_id, clone!.id));
    const [settled_payment] = await clone_payments();
    expect(settled_payment).toMatchObject({ recurring_id: rec_id });

    await handle_intent_succeeded(intent("pi_rebill") as any);
    await handle_intent_succeeded(intent("pi_rebill") as any);

    expect(await all_donations()).toHaveLength(2);
    expect(await rec_row()).toMatchObject(settled_gift);
    expect(await clone_payments()).toEqual([settled_payment]);
    const events = await events_of(test_db.current!.db, npo_id);
    expect(events.map((e) => e.type)).toEqual(["recurring.charged"]);
    expect(events[0]!.data).toMatchObject({
      recurring: {
        id: rec_id,
        state: "active",
        latest_payment_id: clone!.id,
        next_charge_at: "2026-02-01T00:00:00.000Z",
      },
      payment: { id: clone!.id, recurring_id: rec_id, status: "succeeded" },
    });
  });

  describe("a collection a refund reversed after its recurring.charged was lost", () => {
    /** the rebill settled with its event lost, then refunded: the clone and
     * the gift as the settle left them */
    async function lost_then_refunded() {
      await seed_settled_order();
      const rec_id = await seed_partner_recurring(test_db.current!.db, {
        npo_id,
        donation_id: ORDER_ID,
      });
      await expect(
        with_events_broken(test_db.current!.db, () =>
          handle_intent_succeeded(intent("pi_rebill") as any)
        )
      ).rejects.toThrow(/recurring\.charged for .* was not written/);
      const [clone] = (await all_donations()).filter((r) => r.id !== ORDER_ID);
      await test_db
        .current!.db.update(donations)
        .set({ status: "refunded" })
        .where(eq(donations.id, clone!.id));
      const gift = await rec_row();
      vi.clearAllMocks();
      return { rec_id, clone_id: clone!.id, gift };
    }

    const refund_event = (donation_id: string) =>
      emit_reversal_event(test_db.current!.db as never, {
        donation_id,
        type: "payment.refunded",
        kind: "refund",
        ref: "re_1",
        share: 1,
      });

    test("the redelivery writes the one recurring.charged, as the payment was when charged, and changes nothing else", async () => {
      const { rec_id, clone_id, gift } = await lost_then_refunded();

      await handle_intent_succeeded(intent("pi_rebill") as any);
      await handle_intent_succeeded(intent("pi_rebill") as any);

      const events = await events_of(test_db.current!.db, npo_id);
      expect(events.map((e) => e.type)).toEqual(["recurring.charged"]);
      expect(events[0]!.data).toMatchObject({
        recurring: { id: rec_id, latest_payment_id: clone_id },
        payment: { id: clone_id, recurring_id: rec_id, status: "succeeded" },
      });
      expect(await rec_row()).toEqual(gift);
      expect(kinds_of(schedule.mock.calls[0]!)).toEqual(["partner-event"]);
      // no dist or receipt for money the donor got back
      expect(enqueue.mock.calls.flat()).toEqual([]);
      expect(await all_donations()).toHaveLength(2);
    });

    test("the partner hears the charge before its refund, whichever reaches us first", async () => {
      const { clone_id } = await lost_then_refunded();

      await refund_event(clone_id);
      await handle_intent_succeeded(intent("pi_rebill") as any);
      await refund_event(clone_id);

      expect(
        (await events_of(test_db.current!.db, npo_id)).map((e) => e.type)
      ).toEqual(["recurring.charged", "payment.refunded"]);
    });
  });

  test("a gift write that fails inside the settle fails the delivery and leaves the donation unsettled", async () => {
    await seed_settled_order();
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    const db = test_db.current!.db;
    await db.execute(sql`
      create function no_gift_write() returns trigger language plpgsql as
      $$ begin raise exception 'gift write down'; end $$`);
    await db.execute(sql`
      create trigger no_gift_write before update on partner_recurring
      for each row execute function no_gift_write()`);
    try {
      await expect(
        handle_intent_succeeded(intent("pi_rebill") as any)
      ).rejects.toThrow();
    } finally {
      await db.execute(sql`drop trigger no_gift_write on partner_recurring`);
      await db.execute(sql`drop function no_gift_write`);
    }

    // the settle rolled back whole: no clone donation, no queued follow-ups,
    // no event, and the gift as it was
    expect(await all_donations()).toHaveLength(1);
    expect(await events_of(db, npo_id)).toEqual([]);
    expect(enqueue).not.toHaveBeenCalled();
    expect(await rec_row()).toMatchObject({
      state: "pending",
      latest_payment_id: null,
    });

    // the trigger gone, the redelivery settles it
    await handle_intent_succeeded(intent("pi_rebill") as any);
    expect(await all_donations()).toHaveLength(2);
  });

  test("a redelivered failure leaves the failure held since as it is", async () => {
    await seed_settled_order();
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    stripe.invoicePayments.list.mockResolvedValue(failing_invoice(1));
    await failed_attempt("pi_inv", "ch_1");
    // a later attempt's failure is held
    await test_db
      .current!.db.update(partner_recurring)
      .set({ failed_attempt: held_failure });

    await failed_attempt("pi_inv", "ch_1");

    expect((await rec_row()).failed_attempt).toEqual(held_failure);
  });

  test("a redelivered older success leaves the failure of a later collection held", async () => {
    await seed_settled_order();
    await seed_partner_recurring(test_db.current!.db, {
      npo_id,
      donation_id: ORDER_ID,
    });
    const { id } = await handle_intent_succeeded(intent("pi_rebill") as any);
    // the next invoice then fails
    await test_db
      .current!.db.update(partner_recurring)
      .set({ failed_attempt: held_failure });

    await handle_intent_succeeded(intent("pi_rebill") as any);

    expect(await rec_row()).toMatchObject({
      latest_payment_id: id,
      failed_attempt: held_failure,
      next_charge_at: "2026-02-01T00:00:00.000Z",
    });
  });
});

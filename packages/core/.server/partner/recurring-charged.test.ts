import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo } from "$/__tests__/fixtures/funds";
import {
  events_of,
  seed_partner_recurring,
} from "$/__tests__/fixtures/partner";
import type { DbOrTx } from "../pg/queries/helpers";
import type { TestDb } from "../pg/test-utils/pglite";

vi.mock("@/errors/report", () => ({ report_error: vi.fn() }));
vi.mock("../kit/slack", () => ({ fiat_monitor: { send_alert: vi.fn() } }));
vi.mock("../kit/stripe", () => ({ stripe: {} }));
vi.mock("../kit/paypal", () => ({ paypal: {} }));
vi.mock("../kit/queue", () => ({ schedule: vi.fn(async () => {}) }));

const { create_test_db } = await import("../pg/test-utils/pglite");
const { dists } = await import("../pg/schema/dist");
const { donations } = await import("../pg/schema/donation");
const { npos } = await import("../pg/schema/npo");
const {
  partner_events,
  partner_recurring,
  partner_payments,
  partner_tenants,
  partner_keys,
} = await import("../pg/schema/partner");
const { recurring_charged } = await import("./recurring");

let t: TestDb;
const db = () => t.db;
const pg = () => t.db as unknown as DbOrTx;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.client.close();
});

beforeEach(async () => {
  await db().delete(partner_events);
  await db().delete(partner_recurring);
  await db().delete(partner_payments);
  await db().delete(dists);
  await db().delete(donations);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(npos);
});

describe("a later collection of a partner's recurring gift", () => {
  test.each([true, false, null])(
    "carries the plan's contribution row (%s), null included, to its own payment, and no link when the site sent none",
    async (row) => {
      const npo = (await seed_npo(db(), { registration_number: "EIN-RC" }))!;
      await seed_partner_recurring(db(), {
        npo_id: npo.id,
        donation_id: "don-1",
      });
      // the seed leaves the plan's row null; set it so each case is told apart
      await db()
        .update(partner_payments)
        .set({ contribution_row: row })
        .where(eq(partner_payments.donation_id, "don-1"));

      // the collection's own donation, which exists before it is charged
      await db().insert(donations).values({
        id: "don-2",
        upusd: 1,
        status: "settled",
        amount_base: 100,
        amount_tip: 0,
        amount_fee_allowance: 0,
        currency: "USD",
        frequency: "monthly",
        source: "partner-api",
        via: "stripe",
      });

      await recurring_charged(pg(), {
        order_id: "don-1",
        donation_id: "don-2",
      });

      const [charge] = await db()
        .select({
          row: partner_payments.contribution_row,
          gift_url: partner_payments.gift_url,
        })
        .from(partner_payments)
        .where(eq(partner_payments.donation_id, "don-2"));
      expect(charge).toEqual({ row, gift_url: null });
    }
  );

  test.each([
    ["EUR", 0.93423, 0.94, 100, "1.06382978723404"],
    ["JPY", 161.87489999, 150, 1, "0.00666666666666667"],
    ["KWD", 0.30785, 0.31, 100, "3.2258064516129"],
  ])(
    "in %s it is told in its own minor units, at its own rate",
    async (currency, first_rate, rate, per_unit, usd_per_unit) => {
      const npo = (await seed_npo(db(), { registration_number: "EIN-CY" }))!;
      await seed_partner_recurring(db(), {
        npo_id: npo.id,
        donation_id: "don-1",
      });
      await db().update(partner_payments).set({ currency });
      await db().update(donations).set({ currency, upusd: first_rate });
      await db()
        .insert(donations)
        .values({
          id: "don-2",
          upusd: rate,
          status: "settled",
          amount_base: 9000 / per_unit,
          amount_tip: 400 / per_unit,
          amount_fee_allowance: 600 / per_unit,
          currency,
          frequency: "monthly",
          source: "partner-api",
          via: "stripe",
        });

      await recurring_charged(pg(), {
        order_id: "don-1",
        donation_id: "don-1",
      });
      await recurring_charged(pg(), {
        order_id: "don-1",
        donation_id: "don-2",
      });

      const [first, second] = (await events_of(db(), npo.id)).map(
        (e) => e.data.payment as Record<string, any>
      );
      expect(second).toMatchObject({
        currency,
        amount: {
          gift: 9000,
          gift_fee_cover: 500,
          contribution: 400,
          contribution_fee_cover: 100,
        },
        usd_per_unit,
      });
      expect(first!.amount).toEqual(second!.amount);
      expect(first!.usd_per_unit).not.toBe(usd_per_unit);
      const cents = Object.values(second!.amount_usd as object);
      expect(cents.reduce((n, x) => n + x, 0)).toBe(
        Math.round((10_000 / per_unit / rate) * 100)
      );
    }
  );

  test("links to the gift's page with its own payment id, and the event leaves the link out", async () => {
    const npo = (await seed_npo(db(), { registration_number: "EIN-GU" }))!;
    await seed_partner_recurring(db(), {
      npo_id: npo.id,
      donation_id: "don-1",
    });
    const gift_url = "https://hope.better.giving/gift/tok_1";
    await db()
      .update(partner_payments)
      .set({ gift_url })
      .where(eq(partner_payments.donation_id, "don-1"));
    await db().insert(donations).values({
      id: "don-2",
      upusd: 1,
      status: "settled",
      amount_base: 100,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "monthly",
      source: "partner-api",
      via: "stripe",
    });

    await recurring_charged(pg(), { order_id: "don-1", donation_id: "don-1" });
    await recurring_charged(pg(), { order_id: "don-1", donation_id: "don-2" });

    const links = await db()
      .select({
        id: partner_payments.donation_id,
        url: partner_payments.gift_url,
      })
      .from(partner_payments)
      .orderBy(partner_payments.donation_id);
    const events = await events_of(db(), npo.id);
    expect(events.map((e) => (e.data.payment as { id: string }).id)).toEqual([
      "don-1",
      "don-2",
    ]);
    expect(links).toEqual([
      { id: "don-1", url: gift_url },
      { id: "don-2", url: `${gift_url}?payment=don-2` },
    ]);
    expect(JSON.stringify(events)).not.toContain("tok_1");
  });

  test("a replayed recurring.charged states the fees of its distributed share", async () => {
    const npo = (await seed_npo(db(), { registration_number: "EIN-RF" }))!;
    await seed_partner_recurring(db(), {
      npo_id: npo.id,
      donation_id: "don-1",
    });
    const charge = { order_id: "don-1", donation_id: "don-1" };
    await db()
      .update(donations)
      .set({ status: "settled" })
      .where(eq(donations.id, "don-1"));
    await db().insert(dists).values({
      id: "dist-1",
      donation_id: "don-1",
      to_id: npo.id,
      status: "settled",
      date_created: new Date().toISOString(),
      amount_denom: "USD",
      net: 95.3,
      fee_base: 1.5,
      fee_fsa: 0,
      fee_processing: 3.2,
      fee_allowance: 0,
    });

    await recurring_charged(pg(), charge, true);

    const [charged] = await events_of(db(), npo.id);
    expect(charged).toMatchObject({
      type: "recurring.charged",
      data: {
        payment: {
          id: "don-1",
          net_usd: "95.3",
          fees_usd: {
            base: "1.5",
            fiscal_sponsorship: "0",
            processing: "3.2",
            processing_covered_by_donor: false,
          },
        },
      },
    });
  });
});

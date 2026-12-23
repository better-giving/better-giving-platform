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
const { donation_settlements, donations } =
  await import("../pg/schema/donation");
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
    "carries the plan's contribution row (%s), null included, to its own payment",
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
        .select({ row: partner_payments.contribution_row })
        .from(partner_payments)
        .where(eq(partner_payments.donation_id, "don-2"));
      expect(charge).toEqual({ row });
    }
  );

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

  test("a collection refunded before its event is written keeps the collection's date", async () => {
    const npo = (await seed_npo(db(), { registration_number: "EIN-RD" }))!;
    await seed_partner_recurring(db(), {
      npo_id: npo.id,
      donation_id: "don-1",
    });
    await db()
      .update(donations)
      .set({ status: "refunded", updated_at: "2027-01-04T10:00:00.000Z" })
      .where(eq(donations.id, "don-1"));
    await db().insert(donation_settlements).values({
      donation_id: "don-1",
      sttl_id: "pi-1",
      date: "2026-12-31T23:30:00.000Z",
      currency: "USD",
      net: 97,
      fee: 3,
    });

    await recurring_charged(pg(), {
      order_id: "don-1",
      donation_id: "don-1",
    });

    const [charged] = await events_of(db(), npo.id);
    expect(charged).toMatchObject({
      type: "recurring.charged",
      data: { payment: { occurred_at: "2026-12-31T23:30:00.000Z" } },
    });
  });
});

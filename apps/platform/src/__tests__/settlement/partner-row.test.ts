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
import type { IDonationSettled } from "@/donations";
import { seed_npo } from "$/__tests__/fixtures/funds";
import { seed_partner } from "$/__tests__/fixtures/partner";
import type { TestDb } from "$/pg/test-utils/pglite";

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
vi.mock("@/errors/report", () => ({ report_error: vi.fn() }));
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { npos } = await import("$/pg/schema/npo");
const { partner_payments, partner_tenants, partner_keys } =
  await import("$/pg/schema/partner");
const { npo_get } = await import("$/pg/queries/npo");
const { partition_destinations } =
  await import("#/routes/api.q-handler.$event/partition-destinations");
const { npo_plan } = await import("$/settlement/npo-plan");

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await db().delete(partner_payments);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(npos);
});

/** a settled $100 gift with an $8 contribution to `npo_id` */
const settled = (id: string, npo_id: number): IDonationSettled =>
  ({
    id,
    upusd: 1,
    status: "settled",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    amount: { base: 100, tip: 8, fee_allowance: 0 },
    currency: "USD",
    source: "bg-marketplace",
    frequency: "one-time",
    via: "stripe:card",
    from_email: "d@e.com",
    from_public: false,
    to_id: String(npo_id),
    to_name: "n",
    to_type: "npo",
    to_members: [],
    to_tip_allowed: true,
    settlement: {
      id: `sttl-${id}`,
      date: "2026-01-01T00:00:00.000Z",
      currency: "USD",
      net: 108,
      fee: 0,
    },
  }) as unknown as IDonationSettled;

const plan_for = async (don: IDonationSettled) => {
  const { destinations } = await partition_destinations(don);
  const npo = (await npo_get(+don.to_id))!;
  return npo_plan(destinations[0]!, npo);
};

describe("a partner payment's contribution row reaches settlement", () => {
  test("row on: no base fee even where the nonprofit hides the tip row", async () => {
    const npo = (await seed_npo(db(), { hide_bg_tip: true }))!;
    await seed_partner(db(), { npo_id: npo.id, donation_id: "don-on" });
    await db()
      .update(partner_payments)
      .set({ contribution_row: true })
      .where(eq(partner_payments.donation_id, "don-on"));

    const plan = await plan_for(settled("don-on", npo.id));
    expect(plan.dist.fees.base).toBe(0);
    expect(plan.revenue_logs.map((l) => l.type)).toEqual(["tip"]);
  });

  test("row off: 1.5% of the gift, even where the nonprofit shows the row", async () => {
    const npo = (await seed_npo(db(), { hide_bg_tip: false }))!;
    await seed_partner(db(), { npo_id: npo.id, donation_id: "don-off" });
    await db()
      .update(partner_payments)
      .set({ contribution_row: false })
      .where(eq(partner_payments.donation_id, "don-off"));

    const plan = await plan_for(settled("don-off", npo.id));
    expect(plan.dist.fees.base).toBeCloseTo(1.5);
    expect(plan.revenue_logs.map((l) => l.type)).toEqual(["tip", "base-fee"]);
  });

  // the seeded attribution says the form offered the row; a null column is a
  // payment claimed before the column existed
  test.each([
    { offered: true, base_fee: 0 },
    { offered: false, base_fee: 1.5 },
  ])(
    "a partner payment from before the column follows its recorded attribution (offered $offered)",
    async ({ offered, base_fee }) => {
      // the nonprofit's setting says the opposite of the record
      const npo = (await seed_npo(db(), { hide_bg_tip: offered }))!;
      await seed_partner(db(), { npo_id: npo.id, donation_id: "don-old" });
      await db()
        .update(partner_payments)
        .set({
          contribution_row: null,
          attribution: {
            form: { id: "form-1", name: "Spring appeal" },
            contribution_offered: offered,
            deployment_origin: "https://partner.example",
          },
        })
        .where(eq(partner_payments.donation_id, "don-old"));
      const plan = await plan_for(settled("don-old", npo.id));
      expect(plan.dist.fees.base).toBeCloseTo(base_fee);
    }
  );

  test.each([
    { row: true, offered: false, base_fee: 0 },
    { row: false, offered: true, base_fee: 1.5 },
  ])(
    "a stored row flag ($row) beats a recorded attribution that disagrees ($offered)",
    async ({ row, offered, base_fee }) => {
      // the column disagrees with both the record and the nonprofit's setting
      const npo = (await seed_npo(db(), { hide_bg_tip: row }))!;
      await seed_partner(db(), { npo_id: npo.id, donation_id: "don-both" });
      await db()
        .update(partner_payments)
        .set({
          contribution_row: row,
          attribution: {
            form: { id: "form-1", name: "Spring appeal" },
            contribution_offered: offered,
            deployment_origin: "https://partner.example",
          },
        })
        .where(eq(partner_payments.donation_id, "don-both"));

      const plan = await plan_for(settled("don-both", npo.id));
      expect(plan.dist.fees.base).toBeCloseTo(base_fee);
    }
  );

  // both settings, so a lookup that read "no flag" as "row off" (or "row on")
  // can't pass by agreeing with one of them
  test.each([
    { hide: true, base_fee: 1.5 },
    { hide: false, base_fee: 0 },
  ])(
    "a partner row with neither a column nor a recorded flag follows the nonprofit (hide_bg_tip $hide)",
    async ({ hide, base_fee }) => {
      const npo = (await seed_npo(db(), { hide_bg_tip: hide }))!;
      await seed_partner(db(), { npo_id: npo.id, donation_id: "don-bare" });
      await db()
        .update(partner_payments)
        .set({
          contribution_row: null,
          attribution: {
            form: { id: "form-1", name: "Spring appeal" },
            deployment_origin: "https://partner.example",
          } as never,
        })
        .where(eq(partner_payments.donation_id, "don-bare"));

      const plan = await plan_for(settled("don-bare", npo.id));
      expect(plan.dist.fees.base).toBeCloseTo(base_fee);
    }
  );

  test("another donation's partner row never reaches an ordinary donation", async () => {
    const shows = (await seed_npo(db(), { hide_bg_tip: false }))!;
    const hides = (await seed_npo(db(), {
      hide_bg_tip: true,
      registration_number: "EIN-OTHER",
    }))!;
    await seed_partner(db(), { npo_id: shows.id, donation_id: "don-p-off" });
    await db()
      .update(partner_payments)
      .set({ contribution_row: false })
      .where(eq(partner_payments.donation_id, "don-p-off"));
    await seed_partner(db(), { npo_id: hides.id, donation_id: "don-p-on" });
    await db()
      .update(partner_payments)
      .set({ contribution_row: true })
      .where(eq(partner_payments.donation_id, "don-p-on"));

    // a row-off payment must not charge an ordinary donation on a nonprofit
    // that shows the row, nor a row-on one exempt an ordinary donation on a
    // nonprofit that hides it
    expect(
      (await plan_for(settled("don-q-shows", shows.id))).dist.fees.base
    ).toBe(0);
    expect(
      (await plan_for(settled("don-q-hides", hides.id))).dist.fees.base
    ).toBeCloseTo(1.5);
  });

  test("an ordinary donation follows hide_bg_tip", async () => {
    const hides = (await seed_npo(db(), { hide_bg_tip: true }))!;
    const shows = (await seed_npo(db(), {
      hide_bg_tip: false,
      registration_number: "EIN-OTHER",
    }))!;
    expect(
      (await plan_for(settled("don-a", hides.id))).dist.fees.base
    ).toBeCloseTo(1.5);
    expect((await plan_for(settled("don-b", shows.id))).dist.fees.base).toBe(0);
  });
});

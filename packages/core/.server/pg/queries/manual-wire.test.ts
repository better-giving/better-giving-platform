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
import type { TestDb } from "../test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const deductions = vi.hoisted(() => ({ on: false }));

vi.mock("@/errors/report", () => ({ report_error: vi.fn() }));
vi.mock("../../env", () => ({
  stage: "test",
  get owed_deductions() {
    return deductions.on;
  },
}));
vi.mock("@/terms", async (io) => ({
  ...(await io<typeof import("@/terms")>()),
  TERMS_RECOVERY_FROM: "2026-01-01",
  TERMS_POSTED: "",
}));
vi.mock("../../kit/slack", () => ({
  aws_monitor: { send_alert: vi.fn() },
}));
vi.mock("../db", () => ({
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

const { manual_wire_rows, npos_manual_wire, wire_account } =
  await import("./manual-wire");
const { create_test_db } = await import("../test-utils/pglite");
const { npos } = await import("../schema/npo");
const { npo_wire_details, payouts } = await import("../schema/payout");
const { banking_apps } = await import("../schema/banking");
const { dists } = await import("../schema/dist");
const { donations, donation_donors } = await import("../schema/donation");
const { owed_amounts, owed_notices } = await import("../schema/owed");

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  deductions.on = false;
  await db().delete(owed_amounts);
  await db().delete(payouts);
  await db().delete(dists);
  await db().delete(donation_donors);
  await db().delete(donations);
  await db().delete(banking_apps);
  await db().delete(npo_wire_details);
  await db().delete(npos);
});

let seq = 0;
async function seed_npo(
  name: string,
  o: { payout_method?: "wise" | "manual_wire"; payout_minimum?: number } = {}
) {
  seq += 1;
  const [npo] = await db()
    .insert(npos)
    .values({
      registration_number: `EIN-MWQ-${seq}`,
      name,
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      payout_method: o.payout_method ?? "manual_wire",
      payout_minimum: o.payout_minimum,
    })
    .returning();
  return npo!.id;
}

async function seed_gift(id: string, created_at = "2026-08-01T00:00:00.000Z") {
  await db().insert(donations).values({
    id,
    created_at,
    upusd: 1,
    status: "settled",
    amount_base: 100,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
  });
}

/** long as a real dist id, so its mask keeps both ends: `dist..._p-1` */
const source_id = (id: string) => `dist_7f3a9c2e81_${id}`;

async function seed_payout(
  npo_id: number,
  id: string,
  amount: number,
  date: string,
  o: { type?: "pending" | "settled"; source?: "donation" | "liq" | "lock" } = {}
) {
  await db()
    .insert(payouts)
    .values({
      id,
      source_id: source_id(id),
      npo_id,
      source: o.source ?? "donation",
      date,
      amount,
      type: o.type ?? "pending",
    });
}

/** a pending payout of a gift from `donor`, through its dist */
async function seed_donor_payout(
  npo_id: number,
  id: string,
  amount: number,
  date: string,
  donor: { email: string; name?: string }
) {
  await seed_gift(`don-${id}`);
  await db()
    .insert(donation_donors)
    .values({ donation_id: `don-${id}`, ...donor });
  await db()
    .insert(dists)
    .values({
      id: source_id(id),
      donation_id: `don-${id}`,
      status: "settled",
      date_created: date,
      to_id: npo_id,
      amount_denom: "USD",
    });
  await seed_payout(npo_id, id, amount, date);
}

describe("wire_account", () => {
  const save_details = async (
    npo_id: number,
    o: { account_number: string; currency: string }
  ) => {
    await db()
      .insert(npo_wire_details)
      .values({
        npo_id,
        account_holder: "SXM Paws",
        bank_name: "Island Bank",
        swift_bic: "ISLBSXSX",
        ...o,
      });
  };

  test("names the saved wire details over the default bank account, and that account too while it differs", async () => {
    const paws = await seed_npo("SXM Paws");
    await db().insert(banking_apps).values({
      id: "bank-1",
      npo_id: paws,
      status: "default",
      bank_summary: "EUR account ending in 0412",
    });
    expect(await wire_account(paws)).toEqual({
      bank: "EUR account ending in 0412",
      details: null,
      other_bank: null,
    });

    await save_details(paws, {
      account_number: "1100-4482 9",
      currency: "USD",
    });

    expect(await wire_account(paws)).toMatchObject({
      bank: "USD account ending in 4829",
      other_bank: "EUR account ending in 0412",
    });

    await db()
      .update(banking_apps)
      .set({ bank_summary: "USD account ending in 4829" });
    expect((await wire_account(paws)).other_bank).toBeNull();
  });

  test("the row carries the saved details in full, for staff to wire to", async () => {
    const paws = await seed_npo("SXM Paws");
    await seed_payout(paws, "p-1", 75, "2026-09-01T00:00:00.000Z");
    await save_details(paws, { account_number: "110044829", currency: "USD" });

    const [row] = await manual_wire_rows();
    expect(row?.bank).toBe("USD account ending in 4829");
    expect(row?.details).toEqual({
      account_holder: "SXM Paws",
      holder_address: null,
      account_number: "110044829",
      currency: "USD",
      bank_name: "Island Bank",
      bank_address: null,
      swift_bic: "ISLBSXSX",
      routing_number: null,
      intermediary_bank: null,
      note: null,
    });
  });
});

describe("manual_wire_rows", () => {
  test("one row per manual-wire npo with pending payouts, by name, payouts oldest first", async () => {
    const paws = await seed_npo("SXM Paws", { payout_minimum: 100 });
    const acme = await seed_npo("Acme Relief");
    const wise = await seed_npo("Wise Paid", { payout_method: "wise" });
    const idle = await seed_npo("Idle Wire");
    await db().insert(banking_apps).values({
      id: "bank-1",
      npo_id: paws,
      status: "default",
      bank_summary: "USD account ending in 0412",
    });
    await seed_donor_payout(paws, "p-2", 60, "2026-09-02T00:00:00.000Z", {
      email: "ann@example.com",
      name: "Ann",
    });
    await seed_donor_payout(paws, "p-1", 40.5, "2026-09-01T00:00:00.000Z", {
      email: "",
      name: "Bob Donor",
    });
    await seed_payout(paws, "p-3", 10, "2026-09-03T00:00:00.000Z", {
      source: "liq",
    });
    // its dist is gone: no donor on record
    await seed_payout(paws, "p-4", 5, "2026-09-04T00:00:00.000Z");
    await seed_payout(acme, "a-1", 75, "2026-09-05T00:00:00.000Z", {
      source: "lock",
    });
    await seed_payout(wise, "w-1", 500, "2026-09-01T00:00:00.000Z");
    await seed_payout(idle, "i-1", 90, "2026-09-01T00:00:00.000Z", {
      type: "settled",
    });

    expect(await manual_wire_rows()).toEqual([
      {
        npo_id: acme,
        name: "Acme Relief",
        gross: 75,
        owed: 0,
        net: 75,
        minimum: 50,
        bank: "No bank account on file",
        details: null,
        other_bank: null,
        payouts: [
          {
            id: "a-1",
            label: "Investments",
            ref: "dist..._a-1",
            date: "2026-09-05T00:00:00.000Z",
            amount: 75,
          },
        ],
      },
      {
        npo_id: paws,
        name: "SXM Paws",
        gross: 115.5,
        owed: 0,
        net: 115.5,
        minimum: 100,
        bank: "USD account ending in 0412",
        details: null,
        other_bank: null,
        payouts: [
          {
            id: "p-1",
            label: "Bob Donor",
            ref: "dist..._p-1",
            date: "2026-09-01T00:00:00.000Z",
            amount: 40.5,
          },
          {
            id: "p-2",
            label: "ann@example.com",
            ref: "dist..._p-2",
            date: "2026-09-02T00:00:00.000Z",
            amount: 60,
          },
          {
            id: "p-3",
            label: "Savings",
            ref: "dist..._p-3",
            date: "2026-09-03T00:00:00.000Z",
            amount: 10,
          },
          {
            id: "p-4",
            label: "Donation",
            ref: "dist..._p-4",
            date: "2026-09-04T00:00:00.000Z",
            amount: 5,
          },
        ],
      },
    ]);
  });

  test("netting on, what the npo owes comes off the net", async () => {
    deductions.on = true;
    const paws = await seed_npo("SXM Paws");
    await seed_payout(paws, "p-1", 500, "2026-09-01T00:00:00.000Z");
    await seed_owed(paws, "don-owed", 93.2);

    const [row] = await manual_wire_rows();

    expect(row).toMatchObject({ gross: 500, owed: 93.2, net: 406.8 });
  });

  test("an npo whose net is under its minimum keeps its row, with that net and minimum", async () => {
    const small = await seed_npo("Small Wire");
    await seed_payout(small, "s-1", 30, "2026-09-01T00:00:00.000Z");

    expect(await manual_wire_rows()).toMatchObject([
      { npo_id: small, net: 30, minimum: 50 },
    ]);
  });

  test("netting on, an npo the owed takes under its minimum keeps its row; one whose owed covers its pending has none", async () => {
    deductions.on = true;
    const short = await seed_npo("Short Wire");
    await seed_payout(short, "s-1", 100, "2026-09-01T00:00:00.000Z");
    await seed_owed(short, "don-short", 60);
    const covered = await seed_npo("Covered Wire");
    await seed_payout(covered, "c-1", 80, "2026-09-01T00:00:00.000Z");
    await seed_owed(covered, "don-covered", 93.2);

    expect(await manual_wire_rows()).toMatchObject([
      { npo_id: short, gross: 100, owed: 60, net: 40, minimum: 50 },
    ]);
  });

  test.each([
    ["exactly", 80],
    ["more than", 93.2],
  ])(
    "netting on, an npo owing %s its pending total has no row: the cron settles it as recovered",
    async (_, usd) => {
      deductions.on = true;
      const covered = await seed_npo("Covered Wire");
      await seed_payout(covered, "c-1", 80, "2026-09-01T00:00:00.000Z");
      await seed_owed(covered, "don-covered", usd);

      expect(await manual_wire_rows()).toEqual([]);
    }
  );

  test("an inactive npo has no row", async () => {
    const gone = await seed_npo("Gone Wire");
    await db().update(npos).set({ active: false }).where(eq(npos.id, gone));
    await seed_payout(gone, "g-1", 100, "2026-09-01T00:00:00.000Z");

    expect(await manual_wire_rows()).toEqual([]);
  });
});

/** a gift refunded after its grant went out, the npo owing `usd` on it, and
 * told of it so a run may net it */
async function seed_owed(npo_id: number, donation_id: string, usd: number) {
  await seed_gift(donation_id);
  const [owed] = await db()
    .insert(owed_amounts)
    .values({
      donation_id,
      npo_id,
      source: "refund",
      source_ref: `re_${donation_id}`,
      recorded_at: "2026-09-15T00:00:00.000Z",
      received_usd: usd,
    })
    .returning({ id: owed_amounts.id });
  await db().insert(owed_notices).values({
    owed_id: owed!.id,
    kind: "recorded",
    created_at: "2026-09-15T00:00:00.000Z",
    sent_at: "2026-09-15T00:00:00.000Z",
  });
}

describe("npos_manual_wire", () => {
  test("names the manual-wire npos among the ids, and no others", async () => {
    const paws = await seed_npo("SXM Paws");
    const wise = await seed_npo("Wise Paid", { payout_method: "wise" });

    expect(await npos_manual_wire([paws, wise, 99_999])).toEqual(
      new Set([paws])
    );
    expect(await npos_manual_wire([])).toEqual(new Set());
  });
});

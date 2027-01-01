import { and, eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { events_of, seed_partner } from "$/__tests__/fixtures/partner";
import type { TestDb } from "../pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const deductions = vi.hoisted(() => ({ on: false }));

vi.mock("@/errors/report", () => ({ report_error: vi.fn() }));
vi.mock("../env", () => ({
  stage: "test",
  app: { api_encryption_key: Buffer.alloc(32, 1).toString("base64") },
  get owed_deductions() {
    return deductions.on;
  },
}));
// before every gift here, so a row a run may net once its notice is sent
vi.mock("@/terms", async (io) => ({
  ...(await io<typeof import("@/terms")>()),
  TERMS_RECOVERY_FROM: "2026-01-01",
  TERMS_POSTED: "",
}));
vi.mock("../kit/queue", () => ({ schedule: vi.fn(async () => {}) }));
vi.mock("../kit/slack", () => ({
  aws_monitor: { send_alert: vi.fn() },
  fiat_monitor: { send_alert: vi.fn() },
}));
/** the duplicate check misses once, as it does for a concurrent mark of the
 * same wire that commits between that check and this one's insert */
const precheck_miss = vi.hoisted(() => ({ once: false }));
vi.mock("../pg/queries/manual-wire", async (io) => {
  const actual = await io<typeof import("../pg/queries/manual-wire")>();
  return {
    ...actual,
    manual_wire_by_tx: (
      ...args: Parameters<typeof actual.manual_wire_by_tx>
    ) => {
      if (precheck_miss.once) {
        precheck_miss.once = false;
        return Promise.resolve(undefined);
      }
      return actual.manual_wire_by_tx(...args);
    },
  };
});
vi.mock("../kit/wise", () => ({ wise: {} }));
vi.mock("../pg/db", () => ({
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

const { mark_wired } = await import("./manual-wire");
const { poll_wise_returns } = await import("./wise-return");
const { settle_npo_payouts } = await import("./settle");
const { resend_returned } = await import("./resend-returned");
const { grant_run_deductions } = await import("../pg/queries/owed-history");
const { create_test_db } = await import("../pg/test-utils/pglite");
const { banking_apps } = await import("../pg/schema/banking");
const { npos } = await import("../pg/schema/npo");
const { npo_wire_details, payouts, settlements, manual_wires } =
  await import("../pg/schema/payout");
const { donations } = await import("../pg/schema/donation");
const { user } = await import("../pg/schema/auth");
const { owed_amounts, owed_notices } = await import("../pg/schema/owed");

const db = () => test_db.current!.db;

const ADMIN = "admin-1";

beforeAll(async () => {
  test_db.current = await create_test_db();
  await db().insert(user).values({
    id: ADMIN,
    name: "Admin",
    email: "admin@test.com",
    emailVerified: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    first_name: "Admin",
    last_name: "Test",
  });
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  deductions.on = false;
  await db().delete(owed_amounts);
  await db().delete(donations);
  await db().delete(payouts);
  await db().delete(manual_wires);
  await db().delete(settlements);
  await db().delete(npo_wire_details);
  await db().delete(npos);
});

let seq = 0;
async function seed_npo(
  o: {
    cash?: number;
    payout_method?: "wise" | "manual_wire";
    payout_minimum?: number;
    name?: string;
  } = {}
) {
  seq += 1;
  const [npo] = await db()
    .insert(npos)
    .values({
      registration_number: `EIN-WIRE-${seq}`,
      name: o.name ?? `Wire NPO ${seq}`,
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      cash: o.cash ?? 1000,
      payout_minimum: o.payout_minimum,
      payout_method: o.payout_method ?? "manual_wire",
    })
    .returning();
  return npo!.id;
}

async function seed_payout(
  npo_id: number,
  id: string,
  amount: number,
  o: { type?: "pending" | "settled"; date?: string } = {}
) {
  await db()
    .insert(payouts)
    .values({
      id,
      source_id: `dist-${id}`,
      npo_id,
      source: "donation",
      date: o.date ?? "2026-09-01T00:00:00.000Z",
      amount,
      type: o.type ?? "pending",
    });
}

const pending_ids = async (npo_id: number) =>
  (
    await db()
      .select({ id: payouts.id })
      .from(payouts)
      .where(and(eq(payouts.npo_id, npo_id), eq(payouts.type, "pending")))
  ).map((p) => p.id);

/** marks a wire for the npo's payouts pending now, as the page lists them */
const mark = async (
  npo_id: number,
  o: Partial<Parameters<typeof mark_wired>[0]>,
  providers?: readonly string[]
) =>
  mark_wired(
    {
      npo_id,
      payout_ids: await pending_ids(npo_id),
      wire_date: "2026-11-18",
      provider: "Mercury",
      provider_tx_id: "tx-1",
      wire_fee: 0,
      amount_sent: 0,
      recorded_by: ADMIN,
      ...o,
    },
    providers
  );

const payout_types = async () =>
  Object.fromEntries(
    (
      await db().select({ id: payouts.id, type: payouts.type }).from(payouts)
    ).map((r) => [r.id, r.type])
  );

const npo_cash = async (id: number) =>
  (await db().select({ cash: npos.cash }).from(npos).where(eq(npos.id, id)))[0]
    ?.cash;

/** a gift refunded after its grant went out, the npo owing `usd` on it */
async function seed_owed(npo_id: number, donation_id: string, usd: number) {
  await db().insert(donations).values({
    id: donation_id,
    created_at: "2026-08-01T00:00:00.000Z",
    upusd: 1,
    status: "refunded_loss",
    amount_base: usd,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
  });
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
  // the party was told of it, so a run may net it
  await db().insert(owed_notices).values({
    owed_id: owed!.id,
    kind: "recorded",
    created_at: "2026-09-15T00:00:00.000Z",
    sent_at: "2026-09-15T00:00:00.000Z",
  });
}

describe("mark_wired", () => {
  test("settles every pending payout of that nonprofit, debits the net and records the wire", async () => {
    const npo = await seed_npo({ cash: 1000 });
    const other = await seed_npo({ cash: 1000 });
    await seed_payout(npo, "p-1", 60);
    await seed_payout(npo, "p-2", 40);
    await seed_payout(other, "o-1", 70);

    const res = await mark(npo, {
      amount_sent: 75,
      wire_fee: 25,
      provider_tx_id: "mt-9",
    });

    expect(res).toMatchObject({ status: "ok" });
    expect(await payout_types()).toEqual({
      "p-1": "settled",
      "p-2": "settled",
      "o-1": "pending",
    });
    expect(await npo_cash(npo)).toBe(900);
    expect(await npo_cash(other)).toBe(1000);
    const [w] = await db().select().from(manual_wires);
    expect(w).toMatchObject({
      npo_id: npo,
      provider: "Mercury",
      provider_tx_id: "mt-9",
      wire_date: "2026-11-18",
      amount_sent: 75,
      wire_fee: 25,
      recorded_by: ADMIN,
    });
    const [s] = await db().select().from(settlements);
    expect(w!.settlement_id).toBe(s!.id);
    expect(s).toMatchObject({ npo_id: npo, amount: 100, status: "paid" });
    const settled = await db()
      .select({ settled_id: payouts.settled_id })
      .from(payouts)
      .where(eq(payouts.npo_id, npo));
    expect(settled.map((p) => p.settled_id)).toEqual([s!.id, s!.id]);
  });

  test("owing $93.20 on $500 pending, a $406.80 wire settles the payouts, recovers the owed and takes the $500 gross off the cash", async () => {
    deductions.on = true;
    const npo = await seed_npo({ cash: 500 });
    await seed_payout(npo, "p-1", 500);
    await seed_owed(npo, "don-owed", 93.2);

    const res = await mark(npo, { amount_sent: 396.8, wire_fee: 10 });

    expect(res).toMatchObject({ status: "ok", net: 406.8 });
    expect(await payout_types()).toEqual({ "p-1": "settled" });
    expect(await npo_cash(npo)).toBe(0);
    const [s] = await db().select().from(settlements);
    expect(s).toMatchObject({ amount: 406.8 });
    const [row] = await db().select().from(owed_amounts);
    expect(row).toMatchObject({ recovered_usd: 93.2, outstanding_usd: 0 });
  });

  test("the grant history of a recorded wire shows its gross, the deduction by gift and its net", async () => {
    deductions.on = true;
    const npo = await seed_npo({ cash: 500 });
    await seed_payout(npo, "p-1", 500);
    await seed_owed(npo, "don-owed", 93.2);

    const res = await mark(npo, { amount_sent: 396.8, wire_fee: 10 });
    if (res.status !== "ok") throw new Error(`wire refused: ${res.status}`);

    // the settlement's other id is the provider's transaction id, not the
    // ref the deductions sit under
    const run = await grant_run_deductions(npo, res.settlement_id);
    expect(run).toMatchObject({ gross: 500, net: 406.8 });
    expect(run?.deductions).toHaveLength(1);
    expect(run?.deductions[0]).toMatchObject({
      donation_id: "don-owed",
      usd: 93.2,
    });
  });

  test("a wire that is not the net less its fee is refused, and nothing is written", async () => {
    const npo = await seed_npo({ cash: 1000 });
    await seed_payout(npo, "p-1", 100);

    const res = await mark(npo, { amount_sent: 100, wire_fee: 25 });

    expect(res).toEqual({ status: "invalid", field: "amount_sent" });
    expect(await payout_types()).toEqual({ "p-1": "pending" });
    expect(await npo_cash(npo)).toBe(1000);
    expect(await db().select().from(manual_wires)).toEqual([]);
    expect(await db().select().from(settlements)).toEqual([]);
  });

  test("the fee is taken to the cent: $0.10 + $0.20 of payouts, a $0.10 fee, $0.20 sent", async () => {
    const npo = await seed_npo({ payout_minimum: 0 });
    await seed_payout(npo, "p-1", 0.1);
    await seed_payout(npo, "p-2", 0.2);

    const res = await mark(npo, { amount_sent: 0.2, wire_fee: 0.1 });

    expect(res).toMatchObject({ status: "ok", net: 0.3 });
  });

  test("a provider reference already recorded is a duplicate, and nothing is written", async () => {
    const npo = await seed_npo({ cash: 1000 });
    await seed_payout(npo, "p-1", 100);
    expect(await mark(npo, { amount_sent: 100 })).toMatchObject({
      status: "ok",
    });
    await seed_payout(npo, "p-2", 80);
    const before = {
      wires: await db().select().from(manual_wires),
      settlements: await db().select().from(settlements),
      payouts: await payout_types(),
      cash: await npo_cash(npo),
    };

    const res = await mark(npo, { amount_sent: 80 });

    expect(res).toEqual({ status: "duplicate" });
    expect({
      wires: await db().select().from(manual_wires),
      settlements: await db().select().from(settlements),
      payouts: await payout_types(),
      cash: await npo_cash(npo),
    }).toEqual(before);
    expect(before.payouts).toEqual({ "p-1": "settled", "p-2": "pending" });
  });

  test("the same reference at another provider is a different wire", async () => {
    const providers = ["Mercury", "Other Bank"];
    const npo = await seed_npo({ cash: 1000 });
    await seed_payout(npo, "p-1", 100);
    await mark(npo, { amount_sent: 100 }, providers);
    await seed_payout(npo, "p-2", 80);

    const res = await mark(
      npo,
      { amount_sent: 80, provider: "Other Bank" },
      providers
    );

    expect(res).toMatchObject({ status: "ok" });
    expect(await payout_types()).toEqual({
      "p-1": "settled",
      "p-2": "settled",
    });
    expect(await db().select().from(manual_wires)).toHaveLength(2);
  });

  test("a provider outside WIRE_PROVIDERS is refused", async () => {
    const npo = await seed_npo();
    await seed_payout(npo, "p-1", 100);

    const res = await mark(npo, { amount_sent: 100, provider: "Other Bank" });

    expect(res).toEqual({ status: "invalid", field: "provider" });
    expect(await payout_types()).toEqual({ "p-1": "pending" });
  });

  test.each([
    ["a blank or NaN amount", { amount_sent: Number.NaN }, "amount_sent"],
    ["a negative amount", { amount_sent: -100 }, "amount_sent"],
    ["a zero amount", { amount_sent: 0 }, "amount_sent"],
    ["an amount past the cent", { amount_sent: 99.995 }, "amount_sent"],
    ["a blank or NaN fee", { wire_fee: Number.NaN }, "wire_fee"],
    ["a negative fee", { amount_sent: 105, wire_fee: -5 }, "wire_fee"],
    [
      "a fee past the cent",
      { amount_sent: 99.999, wire_fee: 0.001 },
      "wire_fee",
    ],
  ] as const)("%s is refused on its field", async (_, o, field) => {
    const npo = await seed_npo();
    await seed_payout(npo, "p-1", 100);

    const res = await mark(npo, { amount_sent: 100, ...o });

    expect(res).toEqual({ status: "invalid", field });
    expect(await payout_types()).toEqual({ "p-1": "pending" });
  });

  test("a zero fee is fine", async () => {
    const npo = await seed_npo();
    await seed_payout(npo, "p-1", 100);

    expect(await mark(npo, { amount_sent: 100, wire_fee: 0 })).toMatchObject({
      status: "ok",
    });
  });

  test("a payout pending since the page loaded stays pending: the wire settles only the ones posted, and debits only their gross", async () => {
    const npo = await seed_npo({ cash: 1000 });
    await seed_payout(npo, "p-1", 60);
    await seed_payout(npo, "p-2", 40);
    const posted = await pending_ids(npo);
    await seed_payout(npo, "p-3", 25);

    const res = await mark(npo, { amount_sent: 100, payout_ids: posted });

    expect(res).toMatchObject({ status: "ok", net: 100 });
    expect(await payout_types()).toEqual({
      "p-1": "settled",
      "p-2": "settled",
      "p-3": "pending",
    });
    expect(await npo_cash(npo)).toBe(900);
  });

  test("a posted payout refunded since the page loaded refuses the wire, and nothing is written", async () => {
    const npo = await seed_npo({ cash: 1000 });
    await seed_payout(npo, "p-1", 60);
    await seed_payout(npo, "p-2", 40);
    const posted = await pending_ids(npo);
    await db()
      .update(payouts)
      .set({ type: "refunded" })
      .where(eq(payouts.id, "p-2"));

    const res = await mark(npo, { amount_sent: 100, payout_ids: posted });

    expect(res).toEqual({ status: "payouts_changed" });
    expect(await payout_types()).toEqual({
      "p-1": "pending",
      "p-2": "refunded",
    });
    expect(await npo_cash(npo)).toBe(1000);
    expect(await db().select().from(manual_wires)).toEqual([]);
    expect(await db().select().from(settlements)).toEqual([]);
  });

  test.each([
    ["no payouts", []],
    ["a payout twice", ["p-1", "p-1", "p-2"]],
    ["a payout that is not there", ["p-1", "p-2", "p-9"]],
    ["another npo's payout", ["p-1", "p-2", "o-1"]],
    ["a payout settled since", ["p-1", "p-2", "s-1"]],
  ])("%s: payouts_changed, nothing written", async (_, payout_ids) => {
    const npo = await seed_npo({ cash: 1000 });
    const other = await seed_npo({ cash: 1000 });
    await seed_payout(npo, "p-1", 60);
    await seed_payout(npo, "p-2", 40);
    await seed_payout(npo, "s-1", 30, { type: "settled" });
    await seed_payout(other, "o-1", 70);

    const res = await mark(npo, { amount_sent: 100, payout_ids });

    expect(res).toEqual({ status: "payouts_changed" });
    expect(await npo_cash(other)).toBe(1000);
    expect(await payout_types()).toEqual({
      "p-1": "pending",
      "p-2": "pending",
      "s-1": "settled",
      "o-1": "pending",
    });
    expect(await npo_cash(npo)).toBe(1000);
    expect(await db().select().from(manual_wires)).toEqual([]);
    expect(await db().select().from(settlements)).toEqual([]);
  });

  test("a net under the npo's minimum is refused, and nothing is written", async () => {
    const npo = await seed_npo({ cash: 1000, payout_minimum: 150 });
    await seed_payout(npo, "p-1", 100);

    const res = await mark(npo, { amount_sent: 100 });

    expect(res).toEqual({ status: "under_minimum", net: 100, minimum: 150 });
    expect(await payout_types()).toEqual({ "p-1": "pending" });
    expect(await npo_cash(npo)).toBe(1000);
    expect(await db().select().from(manual_wires)).toEqual([]);
  });

  test("with no minimum of its own, the npo is held to the platform's $50", async () => {
    const npo = await seed_npo();
    await seed_payout(npo, "p-1", 40);

    const res = await mark(npo, { amount_sent: 40 });

    expect(res).toEqual({ status: "under_minimum", net: 40, minimum: 50 });
  });

  test("an npo paid by wise is refused, its payouts left pending", async () => {
    const npo = await seed_npo({ payout_method: "wise" });
    await seed_payout(npo, "p-1", 100);

    const res = await mark(npo, { amount_sent: 100 });

    expect(res).toEqual({ status: "not_manual_wire" });
    expect(await payout_types()).toEqual({ "p-1": "pending" });
    expect(await db().select().from(manual_wires)).toEqual([]);
  });

  test("a concurrent mark of the same wire that commits first makes this one a duplicate, and nothing is written", async () => {
    const npo = await seed_npo({ cash: 1000 });
    await seed_payout(npo, "p-1", 100);
    await mark(npo, { amount_sent: 100 });
    await seed_payout(npo, "p-2", 80);
    precheck_miss.once = true;

    const res = await mark(npo, { amount_sent: 80 });

    expect(res).toEqual({ status: "duplicate" });
    expect(await payout_types()).toEqual({
      "p-1": "settled",
      "p-2": "pending",
    });
    expect(await npo_cash(npo)).toBe(900);
    expect(await db().select().from(manual_wires)).toHaveLength(1);
  });
});

/** a wise transfer of the npo's that came back, with no newer account
 * approved since: a wise npo's grants are held on it */
async function seed_returned_transfer(npo_id: number) {
  await db()
    .insert(settlements)
    .values({
      id: `returned-${npo_id}`,
      other_id: "ref-returned",
      npo_id,
      date: "2026-08-01T00:00:00.000Z",
      amount: 200,
      status: "returned",
      recipient_id: "bank-old",
    });
}

describe("a returned wise transfer on record", () => {
  test("does not stop a manual-wire npo being marked wired", async () => {
    const npo = await seed_npo({ cash: 1000 });
    await seed_returned_transfer(npo);
    await seed_payout(npo, "p-1", 100);

    const res = await mark(npo, { amount_sent: 100 });

    expect(res).toMatchObject({ status: "ok" });
    expect(await payout_types()).toEqual({ "p-1": "settled" });
  });

  test("a manual-wire npo whose owed covers its pending settles as recovered with no wire, the cash down by the gross", async () => {
    deductions.on = true;
    const npo = await seed_npo({ cash: 80 });
    await seed_returned_transfer(npo);
    await seed_payout(npo, "p-1", 80);
    await seed_owed(npo, "don-owed", 93.2);

    const res = await settle_npo_payouts(
      { id: npo, name: "n", payout_minimum: 50, payout_method: "manual_wire" },
      ["p-1"],
      null
    );

    expect(res).toMatchObject({ status: "recovered", total: 80 });
    expect(await payout_types()).toEqual({ "p-1": "settled" });
    expect(await npo_cash(npo)).toBe(0);
    expect(await db().select().from(manual_wires)).toEqual([]);
    const [row] = await db().select().from(owed_amounts);
    expect(row).toMatchObject({ recovered_usd: 80 });
  });

  test("a manual-wire npo with a net to pay and no recipient is left untouched", async () => {
    const npo = await seed_npo({ cash: 1000 });
    await seed_returned_transfer(npo);
    await seed_payout(npo, "p-1", 100);

    const res = await settle_npo_payouts(
      { id: npo, name: "n", payout_minimum: 50, payout_method: "manual_wire" },
      ["p-1"],
      null
    );

    expect(res).toEqual({ status: "no_recipient", total: 100 });
    expect(await payout_types()).toEqual({ "p-1": "pending" });
    expect(await npo_cash(npo)).toBe(1000);
  });

  test("still holds a wise npo", async () => {
    const npo = await seed_npo({ cash: 1000, payout_method: "wise" });
    await seed_returned_transfer(npo);
    await seed_payout(npo, "p-1", 100);

    const res = await settle_npo_payouts(
      { id: npo, name: "n", payout_minimum: 50 },
      ["p-1"],
      null
    );

    expect(res).toMatchObject({ status: "held" });
  });

  test("a manual-wire npo's returned payouts go back to pending for the next wire, with no bank account approved", async () => {
    const npo = await seed_npo({ cash: 1000 });
    await seed_returned_transfer(npo);
    await seed_payout(npo, "p-1", 100);
    await db()
      .update(payouts)
      .set({ type: "returned", settled_id: `returned-${npo}` })
      .where(eq(payouts.id, "p-1"));

    const res = await resend_returned(npo);

    expect(res).toEqual({ status: "resent", ids: ["p-1"], manual_wire: true });
    expect(await payout_types()).toEqual({ "p-1": "pending" });
    expect(await pending_ids(npo)).toEqual(["p-1"]);
  });

  test("a wise npo's returned payouts stay returned while it is held", async () => {
    const npo = await seed_npo({ cash: 1000, payout_method: "wise" });
    await seed_returned_transfer(npo);
    await seed_payout(npo, "p-1", 100);
    await db()
      .update(payouts)
      .set({ type: "returned", settled_id: `returned-${npo}` })
      .where(eq(payouts.id, "p-1"));

    const res = await resend_returned(npo);

    expect(res).toMatchObject({ status: "held" });
    expect(await payout_types()).toEqual({ "p-1": "returned" });
  });
});

describe("the wise returns poll", () => {
  test("never asks wise about a manual wire's settlement, and still reads a transfer's", async () => {
    const npo = await seed_npo({ cash: 1000 });
    await seed_payout(npo, "p-1", 100);
    const today = new Date().toISOString();
    await mark(npo, { amount_sent: 100, wire_date: today.slice(0, 10) });
    await db().insert(settlements).values({
      id: "4242",
      other_id: "ref-4242",
      npo_id: npo,
      date: today,
      amount: 50,
      status: "processing",
    });
    const state_of = vi.fn(async () => "processing");

    await poll_wise_returns(state_of);

    expect(state_of.mock.calls).toEqual([[4242]]);
  });
});

describe("payout.settled of a manual wire", () => {
  const told = async (npo_id: number) => {
    const [e] = await events_of(db(), npo_id);
    const { amount, arrived_amount, arrived_currency, fee } = e!.data as Record<
      string,
      unknown
    >;
    return { amount, arrived_amount, arrived_currency, fee };
  };

  test.each<[string, string | null, number | null, string | null]>([
    ["a usd account", "USD account ending in 0412", 7500, "USD"],
    [
      "an account in another currency",
      "EUR account ending in 3000",
      null,
      null,
    ],
    ["an account that names no currency", "Test Bank ***1234", null, null],
    ["no account on file", null, null, null],
  ])(
    "carries the recorded fee, and what arrived only for a known usd account: %s",
    async (_, bank_summary, arrived_amount, arrived_currency) => {
      const npo = await seed_npo({ cash: 1000 });
      await seed_payout(npo, "p-1", 100);
      await seed_partner(db(), { npo_id: npo, donation_id: "d-1" });
      if (bank_summary) {
        await db().insert(banking_apps).values({
          id: "bank-1",
          npo_id: npo,
          status: "default",
          bank_summary,
        });
      }

      const res = await mark(npo, { amount_sent: 75, wire_fee: 25 });

      expect(res).toMatchObject({ status: "ok" });
      expect(await told(npo)).toEqual({
        amount: 10_000,
        arrived_amount,
        arrived_currency,
        fee: 2500,
      });
    }
  );

  test("reads the currency of the saved wire details, not the default bank's", async () => {
    const npo = await seed_npo({ cash: 1000 });
    await seed_payout(npo, "p-1", 100);
    await seed_partner(db(), { npo_id: npo, donation_id: "d-1" });
    await db().insert(banking_apps).values({
      id: "bank-1",
      npo_id: npo,
      status: "default",
      bank_summary: "USD account ending in 0412",
    });
    await db().insert(npo_wire_details).values({
      npo_id: npo,
      account_holder: "Wire NPO",
      account_number: "3000",
      currency: "EUR",
      bank_name: "Test Bank",
      swift_bic: "TESTNL2A",
    });

    await mark(npo, { amount_sent: 75, wire_fee: 25 });

    expect(await told(npo)).toMatchObject({
      arrived_amount: null,
      arrived_currency: null,
    });
  });
});

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { METHODS } from "../../partner/payment-schema";
import {
  create_test_db,
  seed_npo_sql,
  type TestDb,
} from "../test-utils/pglite";
import { donations } from "./donation";
import { npos } from "./npo";
import { partner_payments } from "./partner";

// 0107 holds partner_payments to what its writers already keep: a method the
// api takes, an upper-case currency, a recorded payment that names its
// donation and that donation existing.
let t: TestDb;
let npo: number;

const payment = (gift_id: string) => ({
  npo_id: npo,
  gift_id,
  fingerprint: "fp",
  method: "card",
  currency: "USD",
  amount: {
    gift: 5000,
    gift_fee_cover: 0,
    contribution: 0,
    contribution_fee_cover: 0,
  },
  attribution: {
    form: { id: "f", name: "Give" },
    contribution_offered: false,
    deployment_origin: "https://giving.example.org",
  },
});

const donation = (id: string) => ({
  id,
  upusd: 1,
  status: "intent",
  amount_base: 50,
  amount_tip: 0,
  amount_fee_allowance: 0,
  currency: "USD",
  frequency: "one-time",
  source: "partner-api",
  via: "stripe",
});

const answer = {
  id: "don-1",
  client: { provider: "stripe" as const, token: "pi_secret" },
};

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  await t.db.delete(partner_payments);
  await t.db.delete(donations);
  await t.db.delete(npos);
  npo = await seed_npo_sql(t.client, "EIN-0107");
});

test("a method the api does not take is refused", async () => {
  await expect(
    t.db.insert(partner_payments).values({ ...payment("g"), method: "cheque" })
  ).rejects.toMatchObject({
    cause: { constraint: "partner_payments_method_check" },
  });
});

test.each(METHODS)("the api's method %s is accepted", async (method) => {
  await t.db
    .insert(partner_payments)
    .values({ ...payment(`g-${method}`), method });
});

test("a lower-case currency is refused", async () => {
  await expect(
    t.db.insert(partner_payments).values({ ...payment("g"), currency: "usd" })
  ).rejects.toMatchObject({
    cause: { constraint: "partner_payments_currency_upper_check" },
  });
});

test("a recorded payment with no donation is refused", async () => {
  await expect(
    t.db.insert(partner_payments).values({ ...payment("g"), response: answer })
  ).rejects.toMatchObject({
    cause: { constraint: "partner_payments_recorded_donation_check" },
  });
});

test("a claim holds an id whose donation is not written yet", async () => {
  await t.db
    .insert(partner_payments)
    .values({ ...payment("g"), donation_id: "don-1" });
  const [row] = await t.db.select().from(partner_payments);
  expect(row!.recorded_donation_id).toBeNull();
});

test("a recorded payment names a donation that exists", async () => {
  await expect(
    t.db
      .insert(partner_payments)
      .values({ ...payment("g"), donation_id: "don-1", response: answer })
  ).rejects.toMatchObject({
    cause: {
      constraint: "partner_payments_recorded_donation_id_donations_id_fk",
    },
  });

  await t.db.insert(donations).values(donation("don-1"));
  await t.db
    .insert(partner_payments)
    .values({ ...payment("g"), donation_id: "don-1", response: answer });
  const [row] = await t.db
    .select()
    .from(partner_payments)
    .where(eq(partner_payments.gift_id, "g"));
  expect(row!.recorded_donation_id).toBe("don-1");
});

test("a donation a recorded payment names cannot be deleted", async () => {
  await t.db.insert(donations).values(donation("don-1"));
  await t.db
    .insert(partner_payments)
    .values({ ...payment("g"), donation_id: "don-1", response: answer });

  await expect(
    t.db.delete(donations).where(eq(donations.id, "don-1"))
  ).rejects.toMatchObject({
    cause: {
      constraint: "partner_payments_recorded_donation_id_donations_id_fk",
    },
  });
});

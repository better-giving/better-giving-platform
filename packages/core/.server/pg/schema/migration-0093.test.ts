import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import {
  create_test_db,
  seed_npo_sql,
  type TestDb,
} from "../test-utils/pglite";
import { npos } from "./npo";
import { partner_recurring, partner_wallet_hosts } from "./partner";

// 0093 holds partner_recurring and partner_wallet_hosts to what the writers
// already keep: the gift's state agrees with its ended_at, its interval is one
// the api takes, a host is stored lower-case.
let t: TestDb;
let npo: number;

const recurring = (id: string) => ({
  id,
  npo_id: npo,
  gift_id: `gift-${id}`,
  order_id: `order-${id}`,
  interval: "monthly" as const,
  donor_page_url: "https://partner.example/donor",
  customer_id: "cus_1",
});

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  await t.db.delete(partner_wallet_hosts);
  await t.db.delete(partner_recurring);
  await t.db.delete(npos);
  npo = await seed_npo_sql(t.client, "EIN-0093");
});

test("an ended gift carries its ended_at, and a live one none", async () => {
  const now = new Date().toISOString();
  await t.db
    .insert(partner_recurring)
    .values([
      recurring("rec_live"),
      { ...recurring("rec_ended"), state: "ended" as const, ended_at: now },
    ]);
  await expect(
    t.db
      .insert(partner_recurring)
      .values({ ...recurring("rec_bad_end"), state: "lapsed" as const })
  ).rejects.toMatchObject({ cause: { constraint: "partner_recurring_ended" } });
  await expect(
    t.db
      .insert(partner_recurring)
      .values({ ...recurring("rec_bad_live"), ended_at: now })
  ).rejects.toMatchObject({ cause: { constraint: "partner_recurring_ended" } });
});

test("an interval the api does not take is refused", async () => {
  await expect(
    t.db.insert(partner_recurring).values({
      ...recurring("rec_daily"),
      interval: "daily" as string as "weekly",
    })
  ).rejects.toMatchObject({
    cause: { constraint: "partner_recurring_interval" },
  });
});

test("a mixed-case host is refused", async () => {
  await t.db.insert(partner_wallet_hosts).values({ host: "give.example.org" });
  await expect(
    t.db.insert(partner_wallet_hosts).values({ host: "Give.Example.org" })
  ).rejects.toMatchObject({
    cause: { constraint: "partner_wallet_hosts_host_lower" },
  });
});

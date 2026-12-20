import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { seed_npo } from "#/__tests__/fixtures/funds";
import { EVENT_TYPES } from "../partner/event-types";
import { ensure_partner_tenant } from "../partner/keys";
import { create_endpoint } from "../partner/webhook-endpoints";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import {
  partner_tenants,
  partner_webhook_deliveries,
  partner_webhook_endpoints,
} from "../pg/schema/partner";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";
import { hosted_endpoint_types } from "./endpoint-types";
import { events_url } from "./provision";

let t: TestDb;
const db = () => t.db as unknown as DbOrTx;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  await t.db.delete(hosted_sites);
  await t.db.delete(partner_webhook_deliveries);
  await t.db.delete(partner_webhook_endpoints);
  await t.db.delete(partner_tenants);
  await t.db.delete(npos);
});

/** the types a hosted endpoint was made with before the balance events */
const OLD = EVENT_TYPES.filter((t) => !t.startsWith("balance."));

let n = 0;
const npo = async () => {
  n += 1;
  const row = (await seed_npo(t.db, { registration_number: `EIN-ET${n}` }))!;
  await ensure_partner_tenant(db(), row.id);
  return row.id;
};

const endpoint = async (npo_id: number, url: string, types: string[]) => {
  const made = await create_endpoint(db(), { npo_id, url, types });
  if (!made.ok) throw new Error(made.code);
  return made.endpoint.id;
};

const types_of = async (id: string) =>
  (
    await t.db
      .select({ types: partner_webhook_endpoints.event_types })
      .from(partner_webhook_endpoints)
      .where(eq(partner_webhook_endpoints.id, id))
  )[0].types;

describe("hosted_endpoint_types", () => {
  test("a hosted site's own endpoint takes the types added since it was made, once", async () => {
    const id = await npo();
    await t.db.insert(hosted_sites).values({ npo_id: id, label: "acme" });
    const own = await endpoint(id, events_url("acme"), [...OLD]);

    expect(await hosted_endpoint_types(db())).toBe(1);
    expect(new Set(await types_of(own))).toEqual(new Set(EVENT_TYPES));

    expect(await hosted_endpoint_types(db())).toBe(0);
  });

  test("gives only a hosted site's own endpoint every type, leaving the same nonprofit's other endpoints and non-hosted nonprofits' as they are", async () => {
    const hosted = await npo();
    await t.db.insert(hosted_sites).values({ npo_id: hosted, label: "bravo" });
    const own = await endpoint(hosted, events_url("bravo"), [
      "payment.settled",
    ]);
    const theirs = await endpoint(hosted, "https://crm.example/hook", [
      "payment.settled",
    ]);
    const plain = await npo();
    const elsewhere = await endpoint(plain, "https://site.example/hook", [
      "payment.settled",
    ]);

    expect(await hosted_endpoint_types(db())).toBe(1);

    expect(new Set(await types_of(own))).toEqual(new Set(EVENT_TYPES));
    expect(await types_of(theirs)).toEqual(["payment.settled"]);
    expect(await types_of(elsewhere)).toEqual(["payment.settled"]);
  });
});

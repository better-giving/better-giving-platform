import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo } from "#/__tests__/fixtures/funds";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import type { TestDb } from "../pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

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

import { create_test_db } from "../pg/test-utils/pglite";
import { hosted_site_of, hosted_sites_of } from "./public";

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await db().delete(hosted_sites);
  await db().delete(npos);
});

const site = async (
  npo_id: number,
  label: string,
  patch: Partial<typeof hosted_sites.$inferInsert> = {}
) =>
  db()
    .insert(hosted_sites)
    .values({
      npo_id,
      label,
      ...patch,
    });

const ready = { state: "live", ready_at: new Date().toISOString() } as const;

describe("hosted_site_of", () => {
  test("a live site with its endpoint ready gives the site host", async () => {
    const npo = await seed_npo(db(), { registration_number: "H-1" });
    await site(npo.id, "whales", ready);

    expect(await hosted_site_of(db() as unknown as DbOrTx, npo.id)).toEqual({
      label: "whales",
      host: "whales.better.giving",
      url: "https://whales.better.giving",
    });
  });

  test.each([
    ["no site", undefined],
    ["a site still requested", { state: "requested" }],
    ["a site live but not ready", { state: "live" }],
    ["a failed site", { state: "failed", ready_at: new Date().toISOString() }],
    ["a paused site", { state: "paused", ready_at: new Date().toISOString() }],
  ] as const)("%s is not hosted", async (_c, patch) => {
    const npo = await seed_npo(db(), { registration_number: "H-2" });
    if (patch) await site(npo.id, "nope", patch);

    expect(await hosted_site_of(db() as unknown as DbOrTx, npo.id)).toBeNull();
  });

  test("a ready site with no partner_key_id is hosted (Service Binding auth)", async () => {
    const npo = await seed_npo(db(), { registration_number: "H-7" });
    await site(npo.id, "binding-site", { ...ready, partner_key_id: null });

    expect(await hosted_site_of(db() as unknown as DbOrTx, npo.id)).toEqual({
      label: "binding-site",
      host: "binding-site.better.giving",
      url: "https://binding-site.better.giving",
    });
  });

  test("the batch form answers for the hosted, ready ones only", async () => {
    const a = await seed_npo(db(), { registration_number: "H-3" });
    const b = await seed_npo(db(), { registration_number: "H-4" });
    const c = await seed_npo(db(), { registration_number: "H-5" });
    await site(a.id, "alpha", ready);
    await site(b.id, "bravo", { state: "failed" });

    const found = await hosted_sites_of(db() as unknown as DbOrTx, [
      a.id,
      b.id,
      c.id,
    ]);

    expect([...found.keys()]).toEqual([a.id]);
    expect(await hosted_sites_of(db() as unknown as DbOrTx, [])).toEqual(
      new Map()
    );
  });
});

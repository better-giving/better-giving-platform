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
import { seed_fund, seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { seed_site_key } from "#/__tests__/fixtures/hosted-site";
import { revoke_key } from "../partner/keys";
import type { DbOrTx } from "../pg/queries/helpers";
import { fund_members, funds } from "../pg/schema/fund";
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

import { fund_members_get } from "../pg/queries/fund";
import { npo_name_search, npo_search } from "../pg/queries/npo";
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
  await db().delete(fund_members);
  await db().delete(funds);
  await db().delete(hosted_sites);
  await db().delete(npos);
});

/** a site that went ready holds the live partner key it was given */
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
      ...(patch.ready_at && {
        partner_key_id: await seed_site_key(db(), npo_id),
      }),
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

  test("a ready site whose partner key was revoked is not hosted, and its nonprofit is not listed", async () => {
    const npo = await seed_npo(db(), { registration_number: "H-6" });
    await site(npo.id, "keyless", ready);
    const [row] = await db().select().from(hosted_sites);
    await revoke_key(db() as unknown as DbOrTx, {
      id: row!.partner_key_id!,
      npo_id: npo.id,
      revoked_by: null,
    });

    expect(await hosted_site_of(db() as unknown as DbOrTx, npo.id)).toBeNull();
    expect(
      (await hosted_sites_of(db() as unknown as DbOrTx, [npo.id])).size
    ).toBe(0);
    expect((await npo_search({})).items.map((i) => i.id)).not.toContain(npo.id);
  });

  test("a ready site that holds no partner key is not hosted", async () => {
    const npo = await seed_npo(db(), { registration_number: "H-7" });
    await site(npo.id, "no-key", { ...ready, partner_key_id: null });

    expect(await hosted_site_of(db() as unknown as DbOrTx, npo.id)).toBeNull();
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

describe("the directory and search", () => {
  const seed = async () => {
    const plain = await seed_npo(db(), {
      registration_number: "D-1",
      name: "Plain Org",
    });
    const hosted = await seed_npo(db(), {
      registration_number: "D-2",
      name: "Hosted Org",
    });
    const setting_up = await seed_npo(db(), {
      registration_number: "D-3",
      name: "Setting Up Org",
    });
    const failed = await seed_npo(db(), {
      registration_number: "D-4",
      name: "Failed Org",
    });
    await site(hosted.id, "hosted-org", ready);
    await site(setting_up.id, "setting-up", { state: "live" });
    await site(failed.id, "failed-org", { state: "failed" });
    return { plain, hosted, setting_up, failed };
  };

  test("a hosted, ready nonprofit's donate link is its site; others keep Platform's", async () => {
    const { plain, hosted } = await seed();

    const { items } = await npo_search({});
    const url = (id: number) => items.find((i) => i.id === id)?.donate_url;

    expect(url(hosted.id)).toBe("https://hosted-org.better.giving");
    expect(url(plain.id)).toBe(`http://localhost:4200/donate/${plain.id}`);
  });

  test("a nonprofit whose site is set up but not ready, or failed, is not listed", async () => {
    const { plain, hosted } = await seed();

    const { items } = await npo_search({});

    expect(items.map((i) => i.id).sort()).toEqual([plain.id, hosted.id].sort());
  });

  test("a name search leaves them out too", async () => {
    const { setting_up, failed, hosted } = await seed();

    const ids = async (query: string) =>
      (await npo_search({ query })).items.map((i) => i.id);
    expect(await ids("Setting Up Org")).not.toContain(setting_up.id);
    expect(await ids("Failed Org")).not.toContain(failed.id);
    const named = async (q: string) =>
      (await npo_name_search(q)).map((h) => h.id);
    expect(await named("Setting Up Org")).not.toContain(setting_up.id);
    expect(await named("Hosted Org")).toContain(hosted.id);
  });

  test("a nonprofit is listed once its site turns ready", async () => {
    const { setting_up } = await seed();
    await db()
      .update(hosted_sites)
      .set({
        ...ready,
        partner_key_id: await seed_site_key(db(), setting_up.id),
      })
      .where(eq(hosted_sites.npo_id, setting_up.id));

    const { items } = await npo_search({ query: "Setting Up Org" });

    expect(items[0]?.id).toBe(setting_up.id);
    expect(items[0]?.donate_url).toBe("https://setting-up.better.giving");
  });
});

describe("fundraisers", () => {
  test("a hosted, ready nonprofit is found by the member picker and can be added", async () => {
    const hosted = await seed_npo(db(), {
      registration_number: "F-1",
      name: "Hosted Member",
      fund_opt_in: true,
    });
    await site(hosted.id, "hosted-member", ready);
    const creator = await seed_user(db(), "c@test.com");

    const picked = await npo_search({ fund_opt_in: [true] });
    expect(picked.items.map((i) => i.id)).toEqual([hosted.id]);

    const plain = await seed_npo(db(), { registration_number: "F-2" });
    await seed_fund(db(), {
      id: "fund-h",
      npo_owner: null,
      creator_id: creator.id,
      members: [plain.id, hosted.id],
    });

    expect(await fund_members_get("fund-h")).toEqual([plain.id, hosted.id]);
  });
});

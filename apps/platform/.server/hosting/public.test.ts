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
import { seed_npo } from "#/__tests__/fixtures/funds";
import type { IFund } from "@/campaign/interfaces";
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

import { fund_put } from "../pg/queries/fund";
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
      .set(ready)
      .where(eq(hosted_sites.npo_id, setting_up.id));

    const { items } = await npo_search({ query: "Setting Up Org" });

    expect(items[0]?.id).toBe(setting_up.id);
    expect(items[0]?.donate_url).toBe("https://setting-up.better.giving");
  });
});

describe("fundraisers", () => {
  test.each([
    ["ready", ready],
    ["still being set up", { state: "requested" }],
  ] as const)(
    "a hosted nonprofit whose site is %s is out of the member picker, whatever its setting",
    async (_c, patch) => {
      const plain = await seed_npo(db(), {
        registration_number: "F-1",
        name: "Plain Member",
        fund_opt_in: true,
      });
      const hosted = await seed_npo(db(), {
        registration_number: "F-2",
        name: "Hosted Member",
        fund_opt_in: true,
      });
      await site(hosted.id, "hosted-member", patch);

      const picked = await npo_search({ fund_opt_in: [true] });
      expect(picked.items.map((i) => i.id)).toEqual([plain.id]);
    }
  );

  test("the not-opted-in filter lists a hosted, ready nonprofit", async () => {
    const hosted = await seed_npo(db(), {
      registration_number: "F-3",
      fund_opt_in: true,
    });
    await site(hosted.id, "hosted-out", ready);

    const out = await npo_search({ fund_opt_in: [false] });
    expect(out.items.map((i) => [i.id, i.fund_opt_in])).toEqual([
      [hosted.id, false],
    ]);
  });

  test("a fund can't take a hosted nonprofit as a member", async () => {
    const plain = await seed_npo(db(), { registration_number: "F-4" });
    const hosted = await seed_npo(db(), { registration_number: "F-5" });
    await site(hosted.id, "hosted-blocked", { state: "requested" });

    // the guard runs before any write, so the rest of the fund is not needed
    const fund = { id: "fund-h", members: [plain.id, hosted.id] } as IFund;
    await expect(fund_put(db() as unknown as DbOrTx, fund)).rejects.toThrow(
      `hosted nonprofits can't join a fund: ${hosted.id}`
    );
    expect(await db().select().from(funds)).toEqual([]);
  });
});

import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { seed_npo } from "$/__tests__/fixtures/funds";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";
import {
  HostingError,
  HostingOffError,
  type IRelease,
  type ITenant,
} from "./client";
import { FakeHosting } from "./fake";
import {
  get_site,
  reserve_site,
  update_site,
  update_site_if_unchanged,
} from "./registry";
import { read_release, refresh_all, refresh_site, stop_release } from "./sites";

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
  await t.db.delete(npos);
});

const tenant = (label: string, npo_id: number, over: Partial<ITenant> = {}) =>
  ({
    label,
    host: `${label}.better.giving`,
    npo_id,
    state: "live",
    version: "1.0.0",
    migration: "0001",
    release_id: null,
    error: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...over,
  }) satisfies ITenant;

async function seed_site(slug: string, n: number, state: "live" | "creating") {
  const npo = (await seed_npo(t.db, {
    slug,
    registration_number: `EIN-SITE${n}`,
  }))!;
  const site = await reserve_site(db(), {
    npo_id: npo.id,
    slug,
    name: npo.name,
  });
  await update_site(db(), npo.id, { state });
  return { npo, site };
}

/** a creation attempt whose connector key is out to hosting, written just now */
async function seed_attempt(slug: string, n: number) {
  const seeded = await seed_site(slug, n, "creating");
  await update_site(db(), seeded.npo.id, {
    connector_key_sealed: `sealed-${n}`,
  });
  return seeded;
}

/** the attempt's last write is older than its lease */
const age_attempt = (npo_id: number) =>
  t.db
    .update(hosted_sites)
    .set({ updated_at: sql`now() - interval '10 minutes'` })
    .where(eq(hosted_sites.npo_id, npo_id));

describe("refresh_site", () => {
  test("updates version, migration, state and release id", async () => {
    const { npo } = await seed_site("hope-water", 1, "creating");
    const hosting = new FakeHosting();
    hosting.tenants.set(
      "hope-water",
      tenant("hope-water", npo.id, {
        version: "2.0.0",
        migration: "0009_y",
        release_id: "rel-7",
      })
    );

    const row = await refresh_site(db(), hosting, npo.id);

    expect(row).toMatchObject({
      state: "live",
      version: "2.0.0",
      migration: "0009_y",
      release_id: "rel-7",
    });
    expect(row?.refreshed_at).not.toBeNull();
  });

  test("a site hosting no longer knows is failed with that error, not deleted", async () => {
    const { npo } = await seed_site("gone-site", 2, "live");

    const row = await refresh_site(db(), new FakeHosting(), npo.id);

    expect(row?.state).toBe("failed");
    expect(row?.last_error).toContain("not_found");
    expect(await get_site(db(), npo.id)).not.toBeNull();
  });

  test("a creation in flight that hosting does not report yet is left alone until its lease ends", async () => {
    const { npo } = await seed_attempt("in-flight", 14);
    const before = await get_site(db(), npo.id);
    const hosting = new FakeHosting();

    expect(await refresh_site(db(), hosting, npo.id)).toEqual(before);
    hosting.fail_next_on(
      "get_tenant",
      () =>
        new HostingError({
          status: 403,
          retryable: false,
          code: "forbidden",
          message: "hosting refused the token",
        })
    );
    expect(await refresh_site(db(), hosting, npo.id)).toEqual(before);
    expect(await get_site(db(), npo.id)).toEqual(before);

    await age_attempt(npo.id);
    const stale = await refresh_site(db(), hosting, npo.id);
    expect(stale?.state).toBe("failed");
    expect(stale?.last_error).toContain("not_found");
  });

  test("an answer that changes nothing records the refresh and leaves a writer's read current", async () => {
    const { npo } = await seed_site("same-site", 18, "live");
    await update_site(db(), npo.id, { version: "1.0.0", migration: "0001" });
    const read = (await get_site(db(), npo.id))!;
    const hosting = new FakeHosting();
    hosting.tenants.set("same-site", tenant("same-site", npo.id));

    const row = await refresh_site(db(), hosting, npo.id);

    expect(row?.refreshed_at).not.toBeNull();
    expect(row?.updated_at).toBe(read.updated_at);
    expect(
      await update_site_if_unchanged(db(), read, { last_error: "kept" })
    ).toMatchObject({ last_error: "kept" });
  });

  test("a creation in flight that hosting reports is written", async () => {
    const { npo } = await seed_attempt("in-flight", 15);
    const hosting = new FakeHosting();
    hosting.tenants.set("in-flight", tenant("in-flight", npo.id));

    const row = await refresh_site(db(), hosting, npo.id);

    expect(row).toMatchObject({ state: "live", version: "1.0.0" });
  });

  test("a provision write landing while hosting answers is not overwritten", async () => {
    const { npo } = await seed_site("race-site", 7, "creating");
    const hosting = new FakeHosting();
    // hosting answers from before the tenant existed; provision commits live meanwhile
    hosting.get_tenant = async () => {
      await update_site(db(), npo.id, { state: "live", last_error: null });
      return null;
    };

    const row = await refresh_site(db(), hosting, npo.id);

    expect(row).toMatchObject({ state: "live", last_error: null });
    expect(await get_site(db(), npo.id)).toMatchObject({
      state: "live",
      last_error: null,
    });
  });

  test("a final hosting error is kept as last_error and the state stands", async () => {
    const { npo } = await seed_site("hope-water", 10, "live");
    const hosting = new FakeHosting();
    hosting.fail_next_on(
      "get_tenant",
      () =>
        new HostingError({
          status: 403,
          retryable: false,
          code: "forbidden",
          message: "hosting refused the token",
        })
    );

    const row = await refresh_site(db(), hosting, npo.id);

    expect(row).toMatchObject({
      state: "live",
      last_error: "hosting refused the token",
    });
    expect(row?.refreshed_at).not.toBeNull();
    expect(await get_site(db(), npo.id)).toEqual(row);
  });

  test("a retryable hosting error is thrown and the row is left untouched", async () => {
    const { npo } = await seed_site("hope-water", 11, "live");
    const before = await get_site(db(), npo.id);
    const hosting = new FakeHosting();
    hosting.fail_next_on(
      "get_tenant",
      () =>
        new HostingError({
          status: 503,
          retryable: true,
          code: "unavailable",
          message: "hosting is busy",
        })
    );

    await expect(refresh_site(db(), hosting, npo.id)).rejects.toMatchObject({
      retryable: true,
    });

    expect(await get_site(db(), npo.id)).toEqual(before);
  });

  test("a requested site is answered with no hosting call", async () => {
    const npo = (await seed_npo(t.db, {
      slug: "asked-not",
      registration_number: "EIN-REQ",
    }))!;
    const reserved = await reserve_site(db(), {
      npo_id: npo.id,
      slug: "asked-not",
      name: npo.name,
    });
    await update_site(db(), npo.id, { state: "requested" });
    const hosting = new FakeHosting();
    hosting.tenants.set("asked-not", tenant("asked-not", npo.id));

    const row = await refresh_site(db(), hosting, npo.id);

    expect(row).toMatchObject({ label: reserved.label, state: "requested" });
    expect(hosting.calls).toHaveLength(0);
    expect(await get_site(db(), npo.id)).toEqual(row);
  });

  test("null for a nonprofit with no site; hosting off throws", async () => {
    expect(await refresh_site(db(), new FakeHosting(), 999)).toBeNull();
    await expect(refresh_site(db(), null, 1)).rejects.toBeInstanceOf(
      HostingOffError
    );
  });
});

describe("refresh_all", () => {
  test("updates every site and fails the ones hosting no longer lists", async () => {
    const a = await seed_site("site-a", 3, "creating");
    const b = await seed_site("site-b", 4, "live");
    const hosting = new FakeHosting();
    hosting.tenants.set(
      "site-a",
      tenant("site-a", a.npo.id, { version: "3.1.0" })
    );

    const r = await refresh_all(db(), hosting);

    expect(r).toEqual({ updated: 1, missing: 1 });
    expect((await get_site(db(), a.npo.id))?.version).toBe("3.1.0");
    expect((await get_site(db(), b.npo.id))?.state).toBe("failed");
  });

  test("a creation in flight is left alone when unlisted and written when listed", async () => {
    const out = await seed_attempt("site-a", 16);
    const listed = await seed_attempt("site-b", 17);
    const before = await get_site(db(), out.npo.id);
    const hosting = new FakeHosting();
    hosting.tenants.set("site-b", tenant("site-b", listed.npo.id));

    const r = await refresh_all(db(), hosting);

    expect(r).toEqual({ updated: 1, missing: 0 });
    expect(await get_site(db(), out.npo.id)).toEqual(before);
    expect((await get_site(db(), listed.npo.id))?.state).toBe("live");
  });

  test("a listing that changes nothing records the refresh and leaves a writer's read current", async () => {
    const { npo } = await seed_site("same-site", 19, "live");
    await update_site(db(), npo.id, { version: "1.0.0", migration: "0001" });
    const read = (await get_site(db(), npo.id))!;
    const hosting = new FakeHosting();
    hosting.tenants.set("same-site", tenant("same-site", npo.id));

    expect(await refresh_all(db(), hosting)).toEqual({
      updated: 1,
      missing: 0,
    });

    expect((await get_site(db(), npo.id))?.refreshed_at).not.toBeNull();
    expect(
      await update_site_if_unchanged(db(), read, { last_error: "kept" })
    ).toMatchObject({ last_error: "kept" });
  });

  test("a label hosting holds for another nonprofit is failed as label_taken", async () => {
    const a = await seed_site("site-a", 8, "live");
    const hosting = new FakeHosting();
    hosting.tenants.set("site-a", tenant("site-a", a.npo.id + 1000));

    const r = await refresh_all(db(), hosting);

    expect(r).toEqual({ updated: 0, missing: 1 });
    const row = await get_site(db(), a.npo.id);
    expect(row?.state).toBe("failed");
    expect(row?.last_error).toContain("label_taken");
  });

  test("a site going live while hosting is listed is not overwritten", async () => {
    const a = await seed_site("site-a", 9, "creating");
    const hosting = new FakeHosting();
    // the listing predates the tenant; provision commits live while it pages
    const list = hosting.list_tenants.bind(hosting);
    hosting.list_tenants = async (page) => {
      await update_site(db(), a.npo.id, { state: "live" });
      return list(page);
    };

    const r = await refresh_all(db(), hosting);

    expect(r).toEqual({ updated: 0, missing: 0 });
    expect(await get_site(db(), a.npo.id)).toMatchObject({
      state: "live",
      last_error: null,
    });
  });

  test("a listing that fails on a later page leaves every row as it was", async () => {
    const a = await seed_site("site-a", 12, "creating");
    const b = await seed_site("site-b", 13, "live");
    const before = [
      await get_site(db(), a.npo.id),
      await get_site(db(), b.npo.id),
    ];
    const hosting = new FakeHosting();
    hosting.tenants.set("site-a", tenant("site-a", a.npo.id));
    hosting.tenants.set("site-b", tenant("site-b", b.npo.id));
    const list = hosting.list_tenants.bind(hosting);
    hosting.list_tenants = async (page) => {
      const answer = await list({ ...page, limit: 1 });
      // page one is read; the next call is the one that fails
      hosting.fail_next_on(
        "list_tenants",
        () =>
          new HostingError({
            status: 503,
            retryable: true,
            code: "unavailable",
            message: "hosting is busy",
          })
      );
      return answer;
    };

    await expect(refresh_all(db(), hosting)).rejects.toMatchObject({
      retryable: true,
    });

    expect(hosting.count("list_tenants")).toBe(2);
    expect([
      await get_site(db(), a.npo.id),
      await get_site(db(), b.npo.id),
    ]).toEqual(before);
  });

  test("a requested site is skipped and a tenant with no row is left alone", async () => {
    const npo = (await seed_npo(t.db, {
      slug: "asked-not",
      registration_number: "EIN-REQ2",
    }))!;
    await reserve_site(db(), { npo_id: npo.id, slug: "asked-not", name: "n" });
    await update_site(db(), npo.id, { state: "requested" });
    const before = await get_site(db(), npo.id);
    const hosting = new FakeHosting();
    hosting.tenants.set("stray", tenant("stray", npo.id + 1000));

    const r = await refresh_all(db(), hosting);

    expect(r).toEqual({ updated: 0, missing: 0 });
    expect(await get_site(db(), npo.id)).toEqual(before);
    expect(await t.db.select().from(hosted_sites)).toHaveLength(1);
  });

  test("follows the cursor to the last page", async () => {
    const a = await seed_site("site-a", 5, "creating");
    const b = await seed_site("site-b", 6, "creating");
    const hosting = new FakeHosting();
    hosting.tenants.set("site-a", tenant("site-a", a.npo.id));
    hosting.tenants.set("site-b", tenant("site-b", b.npo.id));
    const list = hosting.list_tenants.bind(hosting);
    hosting.list_tenants = (page) => list({ ...page, limit: 1 });

    const r = await refresh_all(db(), hosting);

    expect(r.updated).toBe(2);
    expect(hosting.count("list_tenants")).toBe(2);
  });
});

describe("releases", () => {
  const release = (state: IRelease["state"]): IRelease => ({
    id: "rel-1",
    version: "2.0.0",
    state,
    total: 10,
    done: 4,
    failed: 0,
    started_at: "2026-12-02T00:00:00Z",
    stopped_at: null,
  });

  test("stop_release is idempotent", async () => {
    const hosting = new FakeHosting();
    hosting.releases.set("rel-1", release("running"));

    const first = await stop_release(hosting, "rel-1");
    const again = await stop_release(hosting, "rel-1");

    expect(first?.state).toBe("stopped");
    expect(again).toEqual(first);
  });

  test("a completed release is answered unchanged", async () => {
    const hosting = new FakeHosting();
    hosting.releases.set("rel-1", release("completed"));
    expect((await stop_release(hosting, "rel-1"))?.state).toBe("completed");
  });

  test("an unknown release is null on stop and on read", async () => {
    const hosting = new FakeHosting();
    expect(await stop_release(hosting, "nope")).toBeNull();
    expect(await read_release(hosting, "nope")).toBeNull();
  });

  test("read_release passes the release through", async () => {
    const hosting = new FakeHosting();
    hosting.releases.set("rel-1", release("running"));
    expect((await read_release(hosting, "rel-1"))?.done).toBe(4);
  });
});

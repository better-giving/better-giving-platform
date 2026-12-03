import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { find_live_key } from "../partner/keys";
import type { ISendResult } from "../partner/webhook-send";
import type { DbOrTx } from "../pg/queries/helpers";
import { user } from "../pg/schema/auth";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import {
  partner_keys,
  partner_tenants,
  partner_webhook_endpoints,
} from "../pg/schema/partner";
import { user_npo_memberships } from "../pg/schema/user";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";
import { HostingError, HostingOffError } from "./client";
import { FakeHosting } from "./fake";
import { events_url, provision_site } from "./provision";
import { get_site, reserve_site } from "./registry";

let t: TestDb;
const as_db = (x: unknown) => x as DbOrTx;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

let out: string[];

beforeEach(async () => {
  await t.db.delete(hosted_sites);
  await t.db.delete(partner_webhook_endpoints);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(user_npo_memberships);
  await t.db.delete(npos);
  await t.db.delete(user);
  out = [];
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
      out.push(a.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const answer = (status: number | null) => async (): Promise<ISendResult> => ({
  status,
  reason: null,
  excerpt: "",
});
const send_204 = { transport: answer(204) };

let n = 0;
async function seed_site_npo(slug = `hope-water-${++n}`, with_member = true) {
  const npo = (await seed_npo(t.db, {
    slug,
    name: "Hope Water",
    registration_number: `EIN-HS${++n}`,
    url: "https://hope.example",
  }))!;
  if (with_member) {
    const u = (await seed_user(t.db, `admin-${n}@hope.test`))!;
    await t.db
      .insert(user_npo_memberships)
      .values({ user_id: u.id, npo_id: npo.id });
  }
  return npo;
}

const run = (
  hosting: FakeHosting | null,
  npo_id: number,
  send: { transport: (r: never) => Promise<ISendResult> } = send_204
) =>
  provision_site({
    db: as_db(t.db),
    hosting,
    npo_id,
    by: null,
    send: send as never,
  });

const keys = (npo_id: number) =>
  t.db.select().from(partner_keys).where(eq(partner_keys.npo_id, npo_id));
const endpoints = (npo_id: number) =>
  t.db
    .select()
    .from(partner_webhook_endpoints)
    .where(eq(partner_webhook_endpoints.npo_id, npo_id));

describe("first provision", () => {
  test("creates one row, one key and one put_tenant carrying that key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();

    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("live");
    expect(r.site.label).toBe("hope-water");
    expect(r.site.version).toBe("1.0.0");
    expect(r.ready).toBe(true);
    expect(await t.db.select().from(hosted_sites)).toHaveLength(1);
    expect(hosting.count("put_tenant")).toBe(1);
    const sent = hosting.stored_keys.get("hope-water")!;
    const live = await keys(npo.id);
    expect(live).toHaveLength(1);
    expect(r.site.partner_key_id).toBe(live[0].id);
    expect((await find_live_key(as_db(t.db), sent))?.id).toBe(live[0].id);
  });

  test("sends the nonprofit's name, ein, website and members", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const body = hosting.calls.find((c) => c.op === "put_tenant")!.body as {
      org: unknown;
      members: unknown;
    };
    expect(body.org).toMatchObject({
      name: "Hope Water",
      website: "https://hope.example",
    });
    expect(body.members).toEqual([
      { email: expect.stringContaining("@hope.test"), role: "admin" },
    ]);
  });

  test("a nonprofit with no member is refused and nothing is made", async () => {
    const npo = await seed_site_npo("lonely", false);
    const hosting = new FakeHosting();

    await expect(run(hosting, npo.id)).rejects.toMatchObject({
      code: "no_members",
    });

    expect(await t.db.select().from(hosted_sites)).toHaveLength(0);
    expect(await keys(npo.id)).toHaveLength(0);
    expect(hosting.calls).toHaveLength(0);
  });
});

describe("rerun", () => {
  test("on a live ready site makes no call and mints no key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const calls = hosting.calls.length;
    const key_ids = (await keys(npo.id)).map((k) => k.id);

    const r = await run(hosting, npo.id);

    expect(r.ready).toBe(true);
    expect(hosting.calls).toHaveLength(calls);
    expect((await keys(npo.id)).map((k) => k.id)).toEqual(key_ids);
  });

  test("after a crash between mint and create ends with one usable key and one tenant", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    // the crash: the process dies inside put_tenant, not a hosting answer
    const real = hosting.put_tenant.bind(hosting);
    hosting.put_tenant = async () => {
      throw new Error("process died");
    };
    await expect(run(hosting, npo.id)).rejects.toThrow("process died");
    const mid = await get_site(as_db(t.db), npo.id);
    expect(mid?.state).toBe("creating");
    expect(mid?.partner_key_id).toBeTruthy();
    hosting.put_tenant = real;

    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("live");
    expect(hosting.tenants.size).toBe(1);
    const all = await keys(npo.id);
    const live = all.filter((k) => k.revoked_at === null);
    expect(live).toHaveLength(1);
    expect(live[0].id).not.toBe(mid?.partner_key_id);
    const sent = hosting.stored_keys.get("hope-water")!;
    expect((await find_live_key(as_db(t.db), sent))?.id).toBe(live[0].id);
  });

  test("when hosting already has the tenant adopts it and mints nothing", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.tenants.set("hope-water", {
      label: "hope-water",
      host: "hope-water.better.giving",
      npo_id: npo.id,
      state: "live",
      version: "2.3.0",
      migration: "0007_x",
      release_id: "rel-1",
      error: null,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    });

    const r = await run(hosting, npo.id);

    expect(r.site.version).toBe("2.3.0");
    expect(r.site.migration).toBe("0007_x");
    expect(r.site.release_id).toBe("rel-1");
    expect(hosting.count("put_tenant")).toBe(0);
    expect(await keys(npo.id)).toHaveLength(0);
  });

  test("a tenant hosting is still creating is adopted as creating", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.create_state = "creating";

    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("creating");
    expect(r.ready).toBe(false);
    expect(await endpoints(npo.id)).toHaveLength(0);
  });
});

describe("failures", () => {
  test("a 5xx leaves failed with the error, and a rerun finishes it", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.fail_next_on(
      "put_tenant",
      () =>
        new HostingError({
          status: 503,
          retryable: true,
          code: "unavailable",
          message: "hosting is busy",
        })
    );

    const first = await run(hosting, npo.id);
    expect(first.site.state).toBe("failed");
    expect(first.site.last_error).toBe("hosting is busy");

    const second = await run(hosting, npo.id);
    expect(second.site.state).toBe("live");
    expect(second.site.last_error).toBeNull();
    expect(hosting.tenants.size).toBe(1);
    const live = (await keys(npo.id)).filter((k) => k.revoked_at === null);
    expect(live).toHaveLength(1);
  });

  test("a 409 is kept as a final error", async () => {
    const npo = await seed_site_npo("hope-water");
    const other = await seed_site_npo("other-org");
    const hosting = new FakeHosting();
    // hosting holds the label for a different nonprofit, unseen by the read
    hosting.tenants.set("hope-water", {
      label: "hope-water",
      host: "hope-water.better.giving",
      npo_id: other.id,
      state: "live",
      version: null,
      migration: null,
      release_id: null,
      error: null,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    });
    hosting.hide_from_get = true;

    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("failed");
    expect(r.site.last_error).toContain("another nonprofit");
    expect(hosting.count("put_tenant")).toBe(1);
  });

  test("hosting off creates nothing", async () => {
    const npo = await seed_site_npo("hope-water");

    await expect(run(null, npo.id)).rejects.toBeInstanceOf(HostingOffError);

    expect(await t.db.select().from(hosted_sites)).toHaveLength(0);
    expect(await keys(npo.id)).toHaveLength(0);
    expect(await endpoints(npo.id)).toHaveLength(0);
  });
});

describe("event endpoint", () => {
  test("is one endpoint after two provisions, and ready only when its test is answered 204", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();

    const first = await run(hosting, npo.id, { transport: answer(500) });
    expect(first.site.state).toBe("live");
    expect(first.ready).toBe(false);
    expect(first.site.ready_at).toBeNull();
    expect(first.site.last_error).toContain("500");

    const second = await run(hosting, npo.id);

    expect(second.ready).toBe(true);
    const eps = await endpoints(npo.id);
    expect(eps).toHaveLength(1);
    expect(eps[0].url).toBe(events_url("hope-water"));
    expect(eps[0].state).toBe("enabled");
    // one tenant, one key: the second run touched neither
    expect(hosting.count("put_tenant")).toBe(1);
    expect(await keys(npo.id)).toHaveLength(1);
  });

  test("a 200 answer to the test does not count the site ready", async () => {
    const npo = await seed_site_npo("hope-water");
    const r = await run(new FakeHosting(), npo.id, { transport: answer(200) });
    expect(r.ready).toBe(false);
  });

  test("the site is sent the endpoint's secret", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const sent = hosting.stored_events.get("hope-water")!;
    expect(sent.url).toBe(events_url("hope-water"));
    expect(sent.secret).toMatch(/^whsec_/);
  });
});

describe("label allocation", () => {
  test("two nonprofits racing for one label get two labels", async () => {
    const a = await seed_site_npo("Same.Slug");
    const b = await seed_site_npo("same_slug");

    const [x, y] = await Promise.all([
      reserve_site(as_db(t.db), { npo_id: a.id, slug: a.slug, name: a.name }),
      reserve_site(as_db(t.db), { npo_id: b.id, slug: b.slug, name: b.name }),
    ]);

    expect(x.label).not.toBe(y.label);
    expect(new Set([x.label, y.label])).toEqual(
      new Set(["same-slug", "same-slug-2"])
    );
  });

  test("one nonprofit reserved twice keeps its first label", async () => {
    const a = await seed_site_npo("hope-water");
    const src = { npo_id: a.id, slug: a.slug, name: a.name };
    const one = await reserve_site(as_db(t.db), src);
    const two = await reserve_site(as_db(t.db), src);
    expect(two.label).toBe(one.label);
    expect(await t.db.select().from(hosted_sites)).toHaveLength(1);
  });
});

describe("secrets", () => {
  test("no log line or error holds a key or an event secret", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.fail_next_on(
      "put_tenant",
      () =>
        new HostingError({
          status: 500,
          retryable: true,
          code: "boom",
          message: "boom",
        })
    );
    const r1 = await run(hosting, npo.id);
    const r2 = await run(hosting, npo.id);

    const key = hosting.stored_keys.get("hope-water")!;
    const secret = hosting.stored_events.get("hope-water")!.secret;
    const seen = JSON.stringify([out, r1, r2]);
    expect(seen).not.toContain(key);
    expect(seen).not.toContain(secret);
  });
});

import { eq, sql } from "drizzle-orm";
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
import { refresh_site } from "./sites";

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

/** resolves for everyone once `n` callers are waiting */
const barrier = (n: number) => {
  let release!: () => void;
  const all = new Promise<void>((r) => {
    release = r;
  });
  let waiting = 0;
  return () => {
    if (++waiting === n) release();
    return all;
  };
};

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

  test("the staff user who ran it is recorded on the key it mints", async () => {
    const npo = await seed_site_npo("hope-water");
    const staff = (await seed_user(t.db, "staff@bg.test"))!;

    await provision_site({
      db: as_db(t.db),
      hosting: new FakeHosting(),
      npo_id: npo.id,
      by: staff.id,
      send: send_204 as never,
    });

    const [key] = await keys(npo.id);
    expect(key.minted_by).toBe(staff.id);
  });

  test("a run with no staff user records no minter", async () => {
    const npo = await seed_site_npo("hope-water");
    await run(new FakeHosting(), npo.id);
    expect((await keys(npo.id))[0].minted_by).toBeNull();
  });

  test("a nonprofit that does not exist is refused and nothing is made", async () => {
    const hosting = new FakeHosting();

    await expect(run(hosting, 987654)).rejects.toMatchObject({
      name: "ProvisionError",
      code: "no_such_nonprofit",
    });

    expect(await t.db.select().from(hosted_sites)).toHaveLength(0);
    expect(hosting.calls).toHaveLength(0);
  });

  test("sends only the five oldest members, oldest first", async () => {
    const npo = await seed_site_npo("hope-water", false);
    // inserted newest first so insertion order is not the answer
    for (const i of [6, 5, 4, 3, 2, 1]) {
      const u = (await seed_user(t.db, `m${i}@hope.test`))!;
      await t.db
        .update(user)
        .set({ createdAt: new Date(Date.UTC(2026, 0, i)) })
        .where(eq(user.id, u.id));
      await t.db
        .insert(user_npo_memberships)
        .values({ user_id: u.id, npo_id: npo.id });
    }
    const hosting = new FakeHosting();

    await run(hosting, npo.id);

    const body = hosting.calls.find((c) => c.op === "put_tenant")!.body as {
      members: unknown;
    };
    expect(body.members).toEqual(
      [1, 2, 3, 4, 5].map((i) => ({ email: `m${i}@hope.test`, role: "admin" }))
    );
  });

  test("a nonprofit with empty ein, website and country is sent as nulls", async () => {
    const npo = (await seed_npo(t.db, {
      slug: "bare-org",
      name: "Bare Org",
      registration_number: "",
      url: "",
      hq_country: "",
    }))!;
    const u = (await seed_user(t.db, "bare@hope.test"))!;
    await t.db
      .insert(user_npo_memberships)
      .values({ user_id: u.id, npo_id: npo.id });
    const hosting = new FakeHosting();

    await run(hosting, npo.id);

    const body = hosting.calls.find((c) => c.op === "put_tenant")!.body as {
      org: unknown;
    };
    expect(body.org).toEqual({
      name: "Bare Org",
      ein: null,
      website: null,
      country: null,
    });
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

/** the attempt's last write is older than its lease, as a crashed run's is */
const age_attempt = (npo_id: number) =>
  t.db
    .update(hosted_sites)
    .set({ updated_at: sql`now() - interval '10 minutes'` })
    .where(eq(hosted_sites.npo_id, npo_id));

describe("overlapping provisions", () => {
  test("a provision beside one whose creation is in flight keeps that run's key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const real = hosting.put_tenant.bind(hosting);
    let second: Awaited<ReturnType<typeof run>> | undefined;
    hosting.put_tenant = async (label, body, attempt) => {
      // a second request arrives while the first's hosting call is out
      second = await run(hosting, npo.id);
      return real(label, body, attempt);
    };

    const first = await run(hosting, npo.id);

    expect(second?.site.state).toBe("creating");
    expect(second?.ready).toBe(false);
    expect(first.site.state).toBe("live");
    expect(hosting.count("put_tenant")).toBe(1);
    const all = await keys(npo.id);
    expect(all).toHaveLength(1);
    expect(all[0].revoked_at).toBeNull();
    const sent = hosting.stored_keys.get("hope-water")!;
    expect((await find_live_key(as_db(t.db), sent))?.id).toBe(all[0].id);
  });

  test("an attempt older than its lease is replaced and its key revoked", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const real = hosting.put_tenant.bind(hosting);
    hosting.put_tenant = async () => {
      throw new Error("process died");
    };
    await expect(run(hosting, npo.id)).rejects.toThrow("process died");
    const dead = (await get_site(as_db(t.db), npo.id))!.partner_key_id;
    hosting.put_tenant = real;

    // inside the lease the abandoned attempt still looks owned
    expect((await run(hosting, npo.id)).site.state).toBe("creating");
    expect(hosting.count("get_tenant")).toBe(2);
    expect((await keys(npo.id)).filter((k) => !k.revoked_at)).toHaveLength(1);

    await age_attempt(npo.id);
    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("live");
    const revoked = (await keys(npo.id)).find((k) => k.id === dead);
    expect(revoked?.revoked_at).not.toBeNull();
  });
});

describe("replacement site", () => {
  test("a ready site hosting lost needs endpoint setup again, ready only on a 204 test", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    expect((await run(hosting, npo.id)).ready).toBe(true);
    const events_before = hosting.count("put_events");

    hosting.lose_tenant("hope-water");
    const lost = await refresh_site(as_db(t.db), hosting, npo.id);
    expect(lost?.state).toBe("failed");
    expect(lost?.ready_at).toBeNull();

    const failed_test = await run(hosting, npo.id, { transport: answer(500) });
    expect(failed_test.site.state).toBe("live");
    expect(failed_test.ready).toBe(false);
    expect(failed_test.site.ready_at).toBeNull();
    expect(hosting.count("put_events")).toBe(events_before + 1);
    expect(hosting.count("put_tenant")).toBe(2);

    const done = await run(hosting, npo.id);
    expect(done.ready).toBe(true);
    expect(done.site.ready_at).not.toBeNull();
    expect(hosting.count("put_events")).toBe(events_before + 2);
  });
});

describe("attempt-scoped idempotency keys", () => {
  const put_keys = (h: FakeHosting, op: "put_tenant" | "put_events") =>
    h.calls.filter((c) => c.op === op).map((c) => c.idempotency_key);

  test("a re-provisioned site hosting lost is a new request that receives the new key and ends ready", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const first_key = hosting.stored_keys.get("hope-water")!;

    hosting.lose_tenant("hope-water");
    expect((await refresh_site(as_db(t.db), hosting, npo.id))?.state).toBe(
      "failed"
    );
    const r = await run(hosting, npo.id);

    expect(r.ready).toBe(true);
    expect(r.site.state).toBe("live");
    // hosting holds a tenant again, made with a key it had not seen
    expect(hosting.tenants.has("hope-water")).toBe(true);
    const sent = hosting.stored_keys.get("hope-water")!;
    expect(sent).not.toBe(first_key);
    const [a, b] = put_keys(hosting, "put_tenant");
    expect(a).not.toBe(b);
    // and that key is the one live key, the old one revoked
    const live = (await keys(npo.id)).filter((k) => k.revoked_at === null);
    expect(live).toHaveLength(1);
    expect((await find_live_key(as_db(t.db), sent))?.id).toBe(live[0].id);
    expect(await find_live_key(as_db(t.db), first_key)).toBeNull();
  });

  test("a retry carrying the same attempt's key replays and creates nothing twice", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const body = {
      npo_id: npo.id,
      org: { name: "n", ein: null, website: null, country: null },
      members: [],
      partner_key: "spk_one",
    };

    const first = await hosting.put_tenant("hope-water", body, "key-1");
    const again = await hosting.put_tenant(
      "hope-water",
      { ...body, partner_key: "spk_two" },
      "key-1"
    );

    expect(first.created).toBe(true);
    expect(again.created).toBe(false);
    expect(hosting.tenants.size).toBe(1);
    expect(hosting.stored_keys.get("hope-water")).toBe("spk_one");

    // after hosting loses the tenant, the same key still replays and creates
    // nothing; only a new attempt's key is a new request
    hosting.lose_tenant("hope-water");
    const replay = await hosting.put_tenant("hope-water", body, "key-1");
    expect(replay.created).toBe(false);
    expect(hosting.tenants.size).toBe(0);
    const fresh = await hosting.put_tenant(
      "hope-water",
      { ...body, partner_key: "spk_three" },
      "key-2"
    );
    expect(fresh.created).toBe(true);
    expect(hosting.stored_keys.get("hope-water")).toBe("spk_three");
  });

  test("replacement event setup sends the secret to hosting as a new request", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);

    hosting.lose_tenant("hope-water");
    expect(hosting.stored_events.has("hope-water")).toBe(false);
    await refresh_site(as_db(t.db), hosting, npo.id);
    await run(hosting, npo.id);

    const [a, b] = put_keys(hosting, "put_events");
    expect(a).not.toBe(b);
    const sent = hosting.stored_events.get("hope-water")!;
    expect(sent.url).toBe(events_url("hope-water"));
    expect(sent.secret).toMatch(/^whsec_/);
  });
});

describe("a write during the signed test", () => {
  test("a failure recorded while the test is out is not erased and the site is not ready", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();

    const r = await run(hosting, npo.id, {
      transport: async () => {
        // a refresh lands while the test request is out
        hosting.tenants.get("hope-water")!.state = "failed";
        hosting.tenants.get("hope-water")!.error = {
          code: "build_failed",
          message: "starter form did not render",
        };
        await refresh_site(as_db(t.db), hosting, npo.id);
        return { status: 204, reason: null, excerpt: "" };
      },
    });

    expect(r.ready).toBe(false);
    expect(r.site.state).toBe("failed");
    expect(r.site.last_error).toContain("build_failed");
    expect(r.site.ready_at).toBeNull();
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
    await age_attempt(npo.id);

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

describe("concurrent runs", () => {
  test("two provisions at once leave one live key, the one the row and hosting hold", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    // both runs ask hosting before either creates: the double click
    const both_asked = barrier(2);
    const get = hosting.get_tenant.bind(hosting);
    hosting.get_tenant = async (label) => {
      const answer = await get(label);
      await both_asked();
      return answer;
    };

    await Promise.all([run(hosting, npo.id), run(hosting, npo.id)]);

    const live = (await keys(npo.id)).filter((k) => k.revoked_at === null);
    expect(live).toHaveLength(1);
    const site = await get_site(as_db(t.db), npo.id);
    expect(site?.partner_key_id).toBe(live[0].id);
    const sent = hosting.stored_keys.get("hope-water")!;
    expect((await find_live_key(as_db(t.db), sent))?.id).toBe(live[0].id);
  });
});

const timed_out = () =>
  new HostingError({
    status: null,
    retryable: true,
    code: "timeout",
    message: "hosting timed out",
  });

describe("failures", () => {
  test("a timed-out create hosting carried out keeps its key through a retry inside the lease", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.lose_next_put_answer(timed_out);
    // hosting is still finishing the create, so its reads miss the tenant
    hosting.hide_from_get = true;

    const first = await run(hosting, npo.id);
    expect(first.site.state).toBe("creating");
    expect(first.site.last_error).toBe("hosting timed out");
    const sent = hosting.stored_keys.get("hope-water")!;
    const in_flight = (await find_live_key(as_db(t.db), sent))!.id;
    expect(first.site.partner_key_id).toBe(in_flight);

    const retry = await run(hosting, npo.id);
    expect(retry.site.state).toBe("creating");
    expect(retry.site.partner_key_id).toBe(in_flight);
    expect(hosting.count("put_tenant")).toBe(1);

    hosting.hide_from_get = false;
    const settled = await run(hosting, npo.id);
    expect(settled.site.state).toBe("live");
    expect(settled.ready).toBe(true);
    const live = (await keys(npo.id)).filter((k) => k.revoked_at === null);
    expect(live.map((k) => k.id)).toEqual([in_flight]);
    expect(settled.site.partner_key_id).toBe(in_flight);
  });

  test("a 5xx keeps the attempt with the error, and a rerun after its lease finishes it", async () => {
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
    expect(first.site.state).toBe("creating");
    expect(first.site.last_error).toBe("hosting is busy");

    const held = await run(hosting, npo.id);
    expect(held.site.state).toBe("creating");
    expect(hosting.count("put_tenant")).toBe(1);

    await age_attempt(npo.id);
    const second = await run(hosting, npo.id);
    expect(second.site.state).toBe("live");
    expect(second.site.last_error).toBeNull();
    expect(hosting.tenants.size).toBe(1);
    const live = (await keys(npo.id)).filter((k) => k.revoked_at === null);
    expect(live).toHaveLength(1);
  });

  test("a hosting error does not overwrite a write that landed while hosting was asked", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    // hosting made the tenant but the answer timed out, and a refresh wrote
    // live before the failure was recorded
    const put = hosting.put_tenant.bind(hosting);
    hosting.put_tenant = async (label, body, attempt) => {
      await put(label, body, attempt);
      await t.db
        .update(hosted_sites)
        .set({ state: "live", updated_at: sql`now()` })
        .where(eq(hosted_sites.npo_id, npo.id));
      throw new HostingError({
        status: 504,
        retryable: true,
        code: "timeout",
        message: "hosting timed out",
      });
    };

    const r = await run(hosting, npo.id, { transport: answer(500) });

    expect(r.site.state).toBe("live");
    expect(r.site.last_error).toBeNull();
    expect((await get_site(as_db(t.db), npo.id))?.state).toBe("live");
  });

  test("an endpoint error does not overwrite a write that landed during the test send", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const paused_mid_send = async (): Promise<ISendResult> => {
      await t.db
        .update(hosted_sites)
        .set({ state: "paused", updated_at: sql`now()` })
        .where(eq(hosted_sites.npo_id, npo.id));
      return { status: 500, reason: null, excerpt: "" };
    };

    const r = await run(hosting, npo.id, { transport: paused_mid_send });

    expect(r.ready).toBe(false);
    expect(r.site.state).toBe("paused");
    expect(r.site.last_error).toBeNull();
  });

  test("a put_tenant 409 is kept as a final error", async () => {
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

  test("a label hosting holds for another nonprofit is label_taken, with no put and no key", async () => {
    const npo = await seed_site_npo("hope-water");
    const other = await seed_site_npo("other-org");
    const hosting = new FakeHosting();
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

    const r = await run(hosting, npo.id);

    expect(r.ready).toBe(false);
    expect(r.site.state).toBe("failed");
    expect(r.site.last_error).toContain("label_taken");
    expect(hosting.count("put_tenant")).toBe(0);
    expect(await keys(npo.id)).toHaveLength(0);
    expect(await endpoints(npo.id)).toHaveLength(0);
  });

  test("a ready site whose label hosting now holds for another nonprofit is label_taken and no longer ready", async () => {
    const npo = await seed_site_npo("hope-water");
    const other = await seed_site_npo("other-org");
    const hosting = new FakeHosting();
    expect((await run(hosting, npo.id)).ready).toBe(true);
    hosting.tenants.get("hope-water")!.state = "paused";
    const paused = await refresh_site(as_db(t.db), hosting, npo.id);
    expect(paused?.ready_at).not.toBeNull();
    hosting.tenants.set("hope-water", {
      ...hosting.tenants.get("hope-water")!,
      npo_id: other.id,
    });

    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("failed");
    expect(r.site.last_error).toContain("label_taken");
    expect(r.site.ready_at).toBeNull();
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
  test("no log line, error, result or stored row holds a key or an event secret", async () => {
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
    await age_attempt(npo.id);
    const r2 = await run(hosting, npo.id);

    const key = hosting.stored_keys.get("hope-water")!;
    const secret = hosting.stored_events.get("hope-water")!.secret;
    expect(key).toMatch(/^spk_/);
    expect(secret).toMatch(/^whsec_/);
    const site = await get_site(as_db(t.db), npo.id);
    const seen = JSON.stringify([out, r1, r2, site]);
    expect(seen).not.toContain(key);
    expect(seen).not.toContain(secret);
    expect(r1.site.last_error).toBe("boom");
  });
});

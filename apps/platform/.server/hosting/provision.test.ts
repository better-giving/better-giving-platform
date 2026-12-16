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
import { find_live_key, revoke_key, unseal } from "../partner/keys";
import { put_members } from "../partner/members";
import { create_endpoint } from "../partner/webhook-endpoints";
import type { ISendResult } from "../partner/webhook-send";
import type { DbOrTx } from "../pg/queries/helpers";
import { user } from "../pg/schema/auth";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import {
  partner_keys,
  partner_members,
  partner_tenants,
  partner_webhook_endpoints,
} from "../pg/schema/partner";
import { registrations } from "../pg/schema/registration";
import { user_npo_memberships } from "../pg/schema/user";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";
import { HostingError, HostingOffError } from "./client";
import { FakeHosting } from "./fake";
import { events_url, provision_site } from "./provision";
import { hosted_site_of, hosted_sites_of } from "./public";
import {
  get_site,
  release_repair_key,
  reserve_site,
  sites_with_live_key,
} from "./registry";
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
  await t.db.delete(partner_members);
  await t.db.delete(hosted_sites);
  await t.db.delete(partner_webhook_endpoints);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(user_npo_memberships);
  await t.db.delete(registrations);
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

  test("the connector key put_tenant carries is in the site's format", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const body = hosting.calls.find((c) => c.op === "put_tenant")!.body as {
      connector_key: string;
    };
    expect(body.connector_key).toMatch(/^bgc_[A-Za-z0-9_-]{43}$/);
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
      { email: expect.stringContaining("@hope.test"), money: true },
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

  test("sends every member, oldest first, not only the first five", async () => {
    const npo = await seed_site_npo("hope-water", false);
    // inserted newest first so insertion order is not the answer
    for (const i of [8, 7, 6, 5, 4, 3, 2, 1]) {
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
      [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({
        email: `m${i}@hope.test`,
        money: true,
      }))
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
      address: { street: null, city: null, state: null, postal_code: null },
      notify_email: "bare@hope.test",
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

describe("the org's address and notification email", () => {
  let reg_n = 0;
  const register = async (
    npo_id: number,
    v: Partial<typeof registrations.$inferInsert>
  ) => {
    await t.db.insert(registrations).values({
      id: `reg-${++reg_n}`,
      r_id: `r-${reg_n}`,
      status: "03",
      status_approved_npo_id: npo_id,
      ...v,
    });
  };
  const sent_org = (hosting: FakeHosting, label: string) =>
    hosting.stored_orgs.get(label)!;

  test("a full registration supplies all four parts and its email", async () => {
    const npo = await seed_site_npo("hope-water");
    await register(npo.id, {
      o_street: "1 Well Rd",
      o_city: "Austin",
      o_state: "TX",
      o_zip: "78701",
      r_email: "reg@hope.test",
    });
    const hosting = new FakeHosting();

    await run(hosting, npo.id);

    expect(sent_org(hosting, "hope-water")).toMatchObject({
      address: {
        street: "1 Well Rd",
        city: "Austin",
        state: "TX",
        postal_code: "78701",
      },
      notify_email: "reg@hope.test",
    });
  });

  test("no registration: the street from the nonprofit, the rest null, the first member's email", async () => {
    const npo = await seed_site_npo("hope-water");
    await t.db
      .update(npos)
      .set({ street_address: "9 Npo St" })
      .where(eq(npos.id, npo.id));
    const hosting = new FakeHosting();

    await run(hosting, npo.id);

    const org = sent_org(hosting, "hope-water");
    expect(org.address).toEqual({
      street: "9 Npo St",
      city: null,
      state: null,
      postal_code: null,
    });
    expect(org.notify_email).toMatch(/^admin-\d+@hope\.test$/);
  });

  test("a registration with no street falls back to the nonprofit's", async () => {
    const npo = await seed_site_npo("hope-water");
    await t.db
      .update(npos)
      .set({ street_address: "9 Npo St" })
      .where(eq(npos.id, npo.id));
    await register(npo.id, { o_city: "Austin", r_email: "reg@hope.test" });
    const hosting = new FakeHosting();

    await run(hosting, npo.id);

    expect(sent_org(hosting, "hope-water").address).toEqual({
      street: "9 Npo St",
      city: "Austin",
      state: null,
      postal_code: null,
    });
  });

  test("blank parts become null, and a blank email falls back to the member", async () => {
    const npo = await seed_site_npo("hope-water");
    await register(npo.id, {
      o_street: "  ",
      o_city: "",
      o_state: " ",
      o_zip: "",
      r_email: "",
    });
    const hosting = new FakeHosting();

    await run(hosting, npo.id);

    const org = sent_org(hosting, "hope-water");
    expect(org.address).toEqual({
      street: null,
      city: null,
      state: null,
      postal_code: null,
    });
    expect(org.notify_email).toMatch(/^admin-\d+@hope\.test$/);
  });

  test("with two members and no registration email, the earliest member's is sent", async () => {
    const npo = await seed_site_npo("hope-water", false);
    const early = (await seed_user(t.db, "early@hope.test"))!;
    const late = (await seed_user(t.db, "late@hope.test"))!;
    await t.db
      .update(user)
      .set({ createdAt: new Date("2020-01-01") })
      .where(eq(user.id, early.id));
    await t.db
      .update(user)
      .set({ createdAt: new Date("2024-01-01") })
      .where(eq(user.id, late.id));
    await t.db.insert(user_npo_memberships).values([
      { user_id: late.id, npo_id: npo.id },
      { user_id: early.id, npo_id: npo.id },
    ]);
    const hosting = new FakeHosting();

    await run(hosting, npo.id);

    expect(sent_org(hosting, "hope-water").notify_email).toBe(
      "early@hope.test"
    );
  });

  test("the most recently updated registration is the one read", async () => {
    const npo = await seed_site_npo("hope-water");
    await register(npo.id, {
      o_city: "Old",
      r_email: "old@hope.test",
      updated_at: "2024-01-01T00:00:00Z",
    });
    await register(npo.id, {
      o_city: "New",
      r_email: "new@hope.test",
      updated_at: "2025-01-01T00:00:00Z",
    });
    await register(npo.id, { o_city: "Unstamped", r_email: "u@hope.test" });
    const hosting = new FakeHosting();

    await run(hosting, npo.id);

    const org = sent_org(hosting, "hope-water");
    expect(org.address.city).toBe("New");
    expect(org.notify_email).toBe("new@hope.test");
  });

  test("no registration email and no member fails clearly and sends nothing", async () => {
    const npo = await seed_site_npo("lonely", false);
    await register(npo.id, { r_email: null, o_city: "Austin" });
    const hosting = new FakeHosting();

    await expect(run(hosting, npo.id)).rejects.toMatchObject({
      code: "no_members",
    });

    expect(hosting.count("put_tenant")).toBe(0);
    expect(await t.db.select().from(hosted_sites)).toHaveLength(0);
  });

  test("a new attempt sends the current values", async () => {
    const npo = await seed_site_npo("hope-water");
    await register(npo.id, { o_city: "Austin", r_email: "old@hope.test" });
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    expect(sent_org(hosting, "hope-water").notify_email).toBe("old@hope.test");

    await t.db
      .update(registrations)
      .set({ o_city: "Dallas", r_email: "new@hope.test" });
    await t.db
      .update(hosted_sites)
      .set({ connector_key_sealed: null })
      .where(eq(hosted_sites.npo_id, npo.id));
    await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(2);
    const org = sent_org(hosting, "hope-water");
    expect(org.address.city).toBe("Dallas");
    expect(org.notify_email).toBe("new@hope.test");
  });

  test("a repair of a site whose stored list is empty proceeds and sends the empty list back", async () => {
    const npo = await seed_site_npo("hope-water");
    // an empty list has no first member to fall back on: the registration's
    // email is the contact
    await register(npo.id, { o_city: "Austin", r_email: "reg@hope.test" });
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await put_members(as_db(t.db), npo.id, 5, []);
    await t.db
      .update(hosted_sites)
      .set({ connector_key_sealed: null })
      .where(eq(hosted_sites.npo_id, npo.id));

    await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(2);
    const last = hosting.calls.filter((c) => c.op === "put_tenant").at(-1)!;
    expect((last.body as { members: unknown[] }).members).toEqual([]);
    expect(sent_org(hosting, "hope-water").notify_email).toBe("reg@hope.test");
    const [row] = await t.db
      .select()
      .from(hosted_sites)
      .where(eq(hosted_sites.npo_id, npo.id));
    expect(row.connector_key_sealed).not.toBeNull();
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

  describe("a stale attempt answering after a replacement claimed the row", () => {
    const unavailable = (message: string, retryable: boolean) =>
      new HostingError({
        status: retryable ? 503 : 400,
        retryable,
        code: retryable ? "unavailable" : "bad_request",
        message,
      });

    /** run A's put_tenant is out; its lease ages and run B replaces the attempt
     * with a new key id, B's own create failing so the row is left creating on
     * B's key with B's error. `answer_a` then decides what A hears. */
    async function a_answers_late(answer_a: (h: FakeHosting) => void) {
      const npo = await seed_site_npo("hope-water");
      const hosting = new FakeHosting();
      const real = hosting.put_tenant.bind(hosting);
      let b_site: Awaited<ReturnType<typeof get_site>> = null;
      hosting.put_tenant = async (label, body, attempt) => {
        hosting.put_tenant = real;
        await age_attempt(npo.id);
        hosting.fail_next_on("put_tenant", () =>
          unavailable("B is busy", true)
        );
        const b = await run(hosting, npo.id);
        expect(b.site.state).toBe("creating");
        b_site = await get_site(as_db(t.db), npo.id);
        answer_a(hosting);
        return real(label, body, attempt);
      };

      const a = await run(hosting, npo.id);
      return { npo, hosting, a, b_site: b_site! };
    }

    test("A's success does not mark the row live or clear B's error", async () => {
      const { npo, a, b_site } = await a_answers_late(() => {});

      expect(b_site.last_error).toBe("B is busy");
      const row = await get_site(as_db(t.db), npo.id);
      expect(row).toEqual(b_site);
      expect(a.site).toEqual(b_site);
      expect(a.ready).toBe(false);
    });

    test.each([
      ["retryable", true],
      ["final", false],
    ])("A's %s error does not overwrite B's row", async (_, retryable) => {
      const { npo, a, b_site } = await a_answers_late((h) =>
        h.fail_next_on("put_tenant", () => unavailable("A failed", retryable))
      );

      expect(b_site.last_error).toBe("B is busy");
      const row = await get_site(as_db(t.db), npo.id);
      expect(row).toEqual(b_site);
      expect(a.site).toEqual(b_site);
      expect(a.ready).toBe(false);
    });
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

  test("a rerun inside the lease sends nothing; past it, a new request carrying the replacement key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    // hosting carried the create out but its answer was lost and its reads
    // still miss the tenant
    hosting.lose_next_put_answer(
      () =>
        new HostingError({
          status: 504,
          retryable: true,
          code: "timeout",
          message: "hosting timed out",
        })
    );
    hosting.hide_from_get = true;
    await run(hosting, npo.id);
    const first_key = hosting.stored_keys.get("hope-water")!;

    await run(hosting, npo.id);
    expect(put_keys(hosting, "put_tenant")).toHaveLength(1);

    await age_attempt(npo.id);
    await run(hosting, npo.id);

    const [a, b] = put_keys(hosting, "put_tenant");
    expect(put_keys(hosting, "put_tenant")).toHaveLength(2);
    expect(b).not.toBe(a);
    const sent = hosting.stored_keys.get("hope-water")!;
    expect(sent).not.toBe(first_key);
    const live = (await keys(npo.id)).filter((k) => k.revoked_at === null);
    expect(live).toHaveLength(1);
    expect((await find_live_key(as_db(t.db), sent))?.id).toBe(live[0].id);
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

// an accepted nonprofit's admin opens on this stamp. `ready_at` empties again
// when a later attempt starts, and must not shut a nonprofit already let in
test("a site that went ready once stays open through a failed rebuild", async () => {
  const npo = await seed_site_npo("hope-water");
  const hosting = new FakeHosting();
  const first = await run(hosting, npo.id);
  expect(first.site.opened_at).not.toBeNull();

  hosting.lose_tenant("hope-water");
  await refresh_site(as_db(t.db), hosting, npo.id);
  const rebuilt = await run(hosting, npo.id, { transport: answer(500) });

  expect(rebuilt.ready).toBe(false);
  expect(rebuilt.site.opened_at).toEqual(first.site.opened_at);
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

  test("a version change recorded while the test is out still ends ready", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();

    const r = await run(hosting, npo.id, {
      transport: async () => {
        // a rollout moves the site on and a refresh records it
        hosting.tenants.get("hope-water")!.version = "1.1.0";
        await refresh_site(as_db(t.db), hosting, npo.id);
        return { status: 204, reason: null, excerpt: "" };
      },
    });

    expect(r.ready).toBe(true);
    expect(r.site.ready_at).not.toBeNull();
    expect(r.site.version).toBe("1.1.0");
  });

  test("a replaced attempt's passed test does not count the replacement ready", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    let replacement: Awaited<ReturnType<typeof run>> | undefined;

    const r = await run(hosting, npo.id, {
      transport: async () => {
        // hosting loses the tenant and a new attempt recreates it with its own
        // key, its own test failing, before this test's answer comes back
        hosting.lose_tenant("hope-water");
        await refresh_site(as_db(t.db), hosting, npo.id);
        replacement = await run(hosting, npo.id, { transport: answer(500) });
        return { status: 204, reason: null, excerpt: "" };
      },
    });

    expect(replacement?.site.state).toBe("live");
    expect(r.ready).toBe(false);
    expect(r.site.partner_key_id).toBe(replacement?.site.partner_key_id);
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
    expect(r.ready).toBe(false);
    expect(r.site.opened_at).toBeNull();

    const fixed = await run(hosting, npo.id);
    expect(fixed.ready).toBe(true);
    expect(fixed.site.opened_at).not.toBeNull();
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
    // a creation stored its connector key at the claim, so adopting the tenant
    // it carried out leaves the key hosting holds
    expect(unseal(settled.site.connector_key_sealed!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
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

  test("a retryable error written after a slow put_tenant restarts the attempt's lease", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const npo = await seed_site_npo("hope-water");
      const hosting = new FakeHosting();
      const real = hosting.put_tenant.bind(hosting);
      hosting.put_tenant = async () => {
        // the call outlasts the lease before it fails
        vi.setSystemTime(Date.now() + 10 * 60_000);
        throw new HostingError({
          status: 503,
          retryable: true,
          code: "unavailable",
          message: "hosting is busy",
        });
      };

      const first = await run(hosting, npo.id);
      expect(first.site.last_error).toBe("hosting is busy");
      hosting.put_tenant = real;

      const held = await run(hosting, npo.id);
      expect(held.site.state).toBe("creating");
      expect(held.site.partner_key_id).toBe(first.site.partner_key_id);
      expect(hosting.count("put_tenant")).toBe(0);
      expect((await keys(npo.id)).filter((k) => !k.revoked_at)).toHaveLength(1);

      // the restarted lease runs out like any other
      vi.setSystemTime(Date.now() + 10 * 60_000);
      const after = await run(hosting, npo.id);
      expect(after.site.state).toBe("live");
      expect(hosting.count("put_tenant")).toBe(1);
    } finally {
      vi.useRealTimers();
    }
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
  test("a nonprofit already at its endpoint limit ends live, not ready, with the reason on the row", async () => {
    const npo = await seed_site_npo("hope-water");
    for (const n of [1, 2, 3]) {
      const made = await create_endpoint(as_db(t.db), {
        npo_id: npo.id,
        url: `https://partner-${n}.example.com/hook`,
      });
      expect(made.ok).toBe(true);
    }
    const hosting = new FakeHosting();

    const r = await run(hosting, npo.id);

    expect(r.ready).toBe(false);
    expect(r.site.state).toBe("live");
    expect(r.site.ready_at).toBeNull();
    expect(r.site.last_error).toBe(
      "event endpoint was not registered: endpoint_limit"
    );
    // no event setup reached hosting, and no endpoint was added
    expect(hosting.count("put_events")).toBe(0);
    expect(await endpoints(npo.id)).toHaveLength(3);
    // a rerun answers the same, and the stored row carries the reason
    expect((await run(hosting, npo.id)).ready).toBe(false);
    expect((await get_site(as_db(t.db), npo.id))?.last_error).toContain(
      "endpoint_limit"
    );
  });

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

describe("connector key", () => {
  const sealed_of = async (npo_id: number) =>
    (await get_site(as_db(t.db), npo_id))!.connector_key_sealed;

  test("is minted in the site's format, sent with the partner key and stored sealed", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();

    const r = await run(hosting, npo.id);

    const sent = hosting.stored_connector_keys.get("hope-water")!;
    expect(sent).toMatch(/^bgc_[A-Za-z0-9_-]{43}$/);
    const sealed = await sealed_of(npo.id);
    expect(sealed).not.toBeNull();
    expect(sealed).not.toContain(sent);
    expect(unseal(sealed!)).toBe(sent);
    // never in the row's answer or the console
    expect(JSON.stringify([r.site.last_error, out])).not.toContain(sent);
    const body = hosting.calls.find((c) => c.op === "put_tenant")!.body as {
      partner_key: string;
      connector_key: string;
    };
    expect(body.connector_key).toBe(sent);
    expect(body.connector_key).not.toBe(body.partner_key);
  });

  test("a repeat of the same attempt sends nothing and keeps the stored key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const before = await sealed_of(npo.id);

    await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(1);
    expect(await sealed_of(npo.id)).toBe(before);
  });

  test("a new attempt mints and sends a replacement", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const first = hosting.stored_connector_keys.get("hope-water")!;

    hosting.lose_tenant("hope-water");
    await refresh_site(as_db(t.db), hosting, npo.id);
    await run(hosting, npo.id);

    const second = hosting.stored_connector_keys.get("hope-water")!;
    expect(second).not.toBe(first);
    expect(unseal((await sealed_of(npo.id))!)).toBe(second);
  });
});

describe("a live site without a connector key", () => {
  const sealed_of = async (npo_id: number) =>
    (await get_site(as_db(t.db), npo_id))!.connector_key_sealed;
  const lose_key = (npo_id: number) =>
    t.db
      .update(hosted_sites)
      .set({ connector_key_sealed: null })
      .where(eq(hosted_sites.npo_id, npo_id));

  test("gets a new attempt that sends both keys and ends with a sealed key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const first_partner = hosting.stored_keys.get("hope-water")!;
    const first_connector = hosting.stored_connector_keys.get("hope-water")!;
    await lose_key(npo.id);

    const r = await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(2);
    const [a, b] = hosting.calls
      .filter((c) => c.op === "put_tenant")
      .map((c) => c.idempotency_key);
    expect(b).not.toBe(a);
    const partner = hosting.stored_keys.get("hope-water")!;
    const connector = hosting.stored_connector_keys.get("hope-water")!;
    expect(partner).not.toBe(first_partner);
    expect(connector).not.toBe(first_connector);
    expect(r.site.state).toBe("live");
    expect(r.ready).toBe(true);
    expect(unseal((await sealed_of(npo.id))!)).toBe(connector);
    // the old partner key is revoked and the new one is the live key
    const live = (await keys(npo.id)).filter((k) => k.revoked_at === null);
    expect(live).toHaveLength(1);
    expect((await find_live_key(as_db(t.db), partner))?.id).toBe(live[0].id);
    expect(await find_live_key(as_db(t.db), first_partner)).toBeNull();
  });

  test("a live site that has its key makes no hosting call", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const before = await sealed_of(npo.id);
    hosting.calls.length = 0;

    const r = await run(hosting, npo.id);

    expect(hosting.calls).toHaveLength(0);
    expect(r.ready).toBe(true);
    expect(await sealed_of(npo.id)).toBe(before);
  });

  test("a repeat of the repair is safe: nothing more is sent and the key stays", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    await run(hosting, npo.id);
    const repaired = await sealed_of(npo.id);
    const puts = hosting.count("put_tenant");

    await run(hosting, npo.id);
    await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(puts);
    expect(await sealed_of(npo.id)).toBe(repaired);
    expect(
      (await keys(npo.id)).filter((k) => k.revoked_at === null)
    ).toHaveLength(1);
  });

  test("a repair hosting refused leaves no key the site does not hold, and the next provision repairs it", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const first_partner = hosting.stored_keys.get("hope-water")!;
    await lose_key(npo.id);
    hosting.fail_next_on(
      "put_tenant",
      () =>
        new HostingError({
          status: 422,
          retryable: false,
          code: "invalid",
          message: "hosting refused the tenant",
        })
    );

    const failed = await run(hosting, npo.id);
    expect(failed.site.state).toBe("failed");
    expect(await sealed_of(npo.id)).toBeNull();
    // the partner key the site is working with is not revoked by a refusal
    expect((await find_live_key(as_db(t.db), first_partner))?.id).toBe(
      failed.site.partner_key_id
    );
    // the refused repair's own key is revoked and nothing is left pending
    expect(failed.site.repair_key_ids).toEqual([]);
    expect(
      (await keys(npo.id)).filter((k) => k.revoked_at === null)
    ).toHaveLength(1);

    // hosting still holds the old tenant: the rerun adopts it, keyless
    const adopted = await run(hosting, npo.id);
    expect(adopted.site.state).toBe("live");
    expect(await sealed_of(npo.id)).toBeNull();

    // so the key forwarded with is never one the site was not given
    const repaired = await run(hosting, npo.id);
    expect(repaired.site.state).toBe("live");
    expect(unseal((await sealed_of(npo.id))!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
    // only once hosting holds the new partner key is the old one revoked
    expect(await find_live_key(as_db(t.db), first_partner)).toBeNull();
    expect(
      (await find_live_key(as_db(t.db), hosting.stored_keys.get("hope-water")!))
        ?.id
    ).toBe(repaired.site.partner_key_id);
  });

  test("a refresh landing while the repair is out does not drop the new key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    const put = hosting.put_tenant.bind(hosting);
    hosting.put_tenant = async (...args) => {
      // staff refresh the site while hosting is still answering the repair
      await refresh_site(as_db(t.db), hosting, npo.id);
      return put(...args);
    };

    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("live");
    expect(unseal((await sealed_of(npo.id))!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
  });

  /** ends the pending repair's lease, as time passing would */
  const end_lease = async (npo_id: number) => {
    const pending = (await get_site(as_db(t.db), npo_id))!.repair_key_ids.at(
      -1
    )!;
    await t.db
      .update(partner_keys)
      .set({ created_at: sql`now() - interval '10 minutes'` })
      .where(eq(partner_keys.id, pending));
  };
  const live_keys = async (npo_id: number) =>
    (await keys(npo_id)).filter((k) => k.revoked_at === null);

  test("a second repair cannot start while the first holds its lease, even after a refresh marks the row live", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    const puts = hosting.count("put_tenant");
    const put = hosting.put_tenant.bind(hosting);
    let second: Awaited<ReturnType<typeof run>> | null = null;
    hosting.put_tenant = async (...args) => {
      await refresh_site(as_db(t.db), hosting, npo.id);
      expect((await get_site(as_db(t.db), npo.id))!.state).toBe("live");
      second = await run(hosting, npo.id);
      return put(...args);
    };

    const first = await run(hosting, npo.id);

    expect(second).not.toBeNull();
    // only the first repair reached hosting
    expect(hosting.count("put_tenant")).toBe(puts + 1);
    expect(first.site.repair_key_ids).toEqual([]);
    expect(unseal(first.site.connector_key_sealed!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
    expect(await live_keys(npo.id)).toHaveLength(1);
  });

  test("a late reply after a newer repair owns the row writes nothing and revokes its own key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    const put = hosting.put_tenant.bind(hosting);
    let a_partner = "";
    let a_first = true;
    hosting.put_tenant = async (...args) => {
      if (!a_first) return put(...args);
      a_first = false;
      a_partner = args[1].partner_key!;
      // hosting answers A, but the reply is slow: A's lease ends, a refresh
      // marks the row live, and repair B runs to the end first
      const answer = await put(...args);
      await end_lease(npo.id);
      await refresh_site(as_db(t.db), hosting, npo.id);
      await run(hosting, npo.id);
      return answer;
    };

    const a = await run(hosting, npo.id);

    // B's keys are what hosting holds last and what Platform stores
    const b_partner = hosting.stored_keys.get("hope-water")!;
    expect(b_partner).not.toBe(a_partner);
    expect(unseal((await sealed_of(npo.id))!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
    expect(a.site.connector_key_sealed).toBe(await sealed_of(npo.id));
    // A's key is revoked, and only B's is active
    expect(await find_live_key(as_db(t.db), a_partner)).toBeNull();
    const live = await live_keys(npo.id);
    expect(live).toHaveLength(1);
    expect((await find_live_key(as_db(t.db), b_partner))?.id).toBe(live[0].id);
    expect((await get_site(as_db(t.db), npo.id))!.repair_key_ids).toEqual([]);
  });

  test("a repair whose reply was lost keeps its pending key, and a later repair ends with only the newest partner key and connector key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    hosting.lose_next_put_answer(timed_out);

    const lost = await run(hosting, npo.id);

    // hosting may be using the pending key, so it stays beside the old one
    expect(lost.site.repair_key_ids).toHaveLength(1);
    expect(await live_keys(npo.id)).toHaveLength(2);
    expect(await sealed_of(npo.id)).toBeNull();

    // past the lease, once a refresh has marked the site live again
    await end_lease(npo.id);
    await refresh_site(as_db(t.db), hosting, npo.id);
    const later = await run(hosting, npo.id);

    expect(later.site.state).toBe("live");
    expect(later.site.repair_key_ids).toEqual([]);
    const newest = hosting.stored_keys.get("hope-water")!;
    const live = await live_keys(npo.id);
    expect(live).toHaveLength(1);
    expect((await find_live_key(as_db(t.db), newest))?.id).toBe(live[0].id);
    expect(unseal((await sealed_of(npo.id))!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
  });

  test("a repair that takes over a lost one and is refused keeps the lost one's key pending, and the next repair revokes it", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    hosting.lose_next_put_answer(timed_out);
    const lost = await run(hosting, npo.id);
    const lost_key = lost.site.repair_key_ids[0];
    await end_lease(npo.id);
    await refresh_site(as_db(t.db), hosting, npo.id);
    hosting.fail_next_on(
      "put_tenant",
      () =>
        new HostingError({
          status: 422,
          retryable: false,
          code: "invalid",
          message: "hosting refused the tenant",
        })
    );

    const refused = await run(hosting, npo.id);

    expect(refused.site.repair_key_ids).toEqual([lost_key]);
    // the old key and the lost repair's key are active; the refused one's is not
    expect(await live_keys(npo.id)).toHaveLength(2);

    await run(hosting, npo.id);
    const later = await run(hosting, npo.id);

    expect(later.site.repair_key_ids).toEqual([]);
    expect(await live_keys(npo.id)).toHaveLength(1);
    expect(unseal((await sealed_of(npo.id))!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
  });

  test("a creation that replaces a site with a lost repair pending revokes that key and clears it", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    hosting.lose_next_put_answer(timed_out);
    const lost = await run(hosting, npo.id);
    const lost_key = lost.site.repair_key_ids[0];
    // hosting loses the tenant: the next run is a creation, not a repair
    await end_lease(npo.id);
    await age_attempt(npo.id);
    hosting.lose_tenant("hope-water");
    await refresh_site(as_db(t.db), hosting, npo.id);

    const made = await run(hosting, npo.id);

    expect(made.site.repair_key_ids).toEqual([]);
    const live = await live_keys(npo.id);
    expect(live.map((k) => k.id)).not.toContain(lost_key);
    expect(live).toHaveLength(1);
    expect(unseal((await sealed_of(npo.id))!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
  });

  test("a chain of two lost repairs then a successful one ends with exactly one active partner key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    for (let i = 0; i < 2; i++) {
      hosting.lose_next_put_answer(timed_out);
      await run(hosting, npo.id);
      await end_lease(npo.id);
      await refresh_site(as_db(t.db), hosting, npo.id);
    }
    const pending = (await get_site(as_db(t.db), npo.id))!.repair_key_ids;
    // the old key and both unconfirmed repair keys are still active
    expect(pending).toHaveLength(2);
    expect(await live_keys(npo.id)).toHaveLength(3);

    const done = await run(hosting, npo.id);

    expect(done.site.repair_key_ids).toEqual([]);
    const live = await live_keys(npo.id);
    expect(live).toHaveLength(1);
    expect(
      (await find_live_key(as_db(t.db), hosting.stored_keys.get("hope-water")!))
        ?.id
    ).toBe(live[0].id);
    expect(unseal((await sealed_of(npo.id))!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
  });

  test("a refusal that arrives after a newer repair owns the row revokes only its own key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    const working = (await get_site(as_db(t.db), npo.id))!.partner_key_id!;
    const put = hosting.put_tenant.bind(hosting);
    let a_first = true;
    hosting.put_tenant = async (...args) => {
      if (!a_first) return put(...args);
      a_first = false;
      // A's refusal is slow: its lease ends, a refresh marks the row live and
      // repair B claims it, but B's own answer is lost
      await end_lease(npo.id);
      await refresh_site(as_db(t.db), hosting, npo.id);
      hosting.lose_next_put_answer(timed_out);
      await run(hosting, npo.id);
      throw new HostingError({
        status: 422,
        retryable: false,
        code: "invalid",
        message: "hosting refused the tenant",
      });
    };

    await run(hosting, npo.id);

    const row = (await get_site(as_db(t.db), npo.id))!;
    // A's refusal says nothing about B's attempt
    expect(row.state).not.toBe("failed");
    // only B's key is still listed, and A's is revoked
    expect(row.repair_key_ids).toHaveLength(1);
    const live = (await live_keys(npo.id)).map((k) => k.id).sort();
    expect(live).toEqual([working, row.repair_key_ids[0]].sort());
  });

  test("a refusal that arrives after a newer repair has succeeded leaves the site live with that repair's keys", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    const put = hosting.put_tenant.bind(hosting);
    let a_first = true;
    let a_partner = "";
    hosting.put_tenant = async (...args) => {
      if (!a_first) return put(...args);
      a_first = false;
      a_partner = args[1].partner_key!;
      // A's refusal is slow: its lease ends, a refresh marks the row live and
      // repair B runs to the end
      await end_lease(npo.id);
      await refresh_site(as_db(t.db), hosting, npo.id);
      await run(hosting, npo.id);
      throw new HostingError({
        status: 422,
        retryable: false,
        code: "invalid",
        message: "hosting refused the tenant",
      });
    };

    const a = await run(hosting, npo.id);

    const row = (await get_site(as_db(t.db), npo.id))!;
    expect(row.state).toBe("live");
    expect(row.last_error).toBeNull();
    expect(a.site.state).toBe("live");
    expect(a.site.last_error).toBeNull();
    expect(unseal(row.connector_key_sealed!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
    // A's key is revoked and B's partner key is the only active one
    expect(await find_live_key(as_db(t.db), a_partner)).toBeNull();
    const live = await live_keys(npo.id);
    expect(live).toHaveLength(1);
    expect(
      (await find_live_key(as_db(t.db), hosting.stored_keys.get("hope-water")!))
        ?.id
    ).toBe(live[0].id);
    expect(row.repair_key_ids).toEqual([]);
  });

  test("releasing a key that is not the newest says so and leaves updated_at alone; the newest says owned and moves it", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    for (let i = 0; i < 2; i++) {
      hosting.lose_next_put_answer(timed_out);
      await run(hosting, npo.id);
      await end_lease(npo.id);
      await refresh_site(as_db(t.db), hosting, npo.id);
    }
    const before = (await get_site(as_db(t.db), npo.id))!;
    const [older, newest] = before.repair_key_ids;

    const stale = await release_repair_key(as_db(t.db), {
      npo_id: npo.id,
      key_id: older,
      by: null,
    });
    expect(stale.owned).toBe(false);
    expect(stale.row!.repair_key_ids).toEqual([newest]);
    expect(stale.row!.updated_at).toBe(before.updated_at);

    const unlisted = await release_repair_key(as_db(t.db), {
      npo_id: npo.id,
      key_id: older,
      by: null,
    });
    expect(unlisted.owned).toBe(false);
    expect(unlisted.row!.updated_at).toBe(before.updated_at);

    const own = await release_repair_key(as_db(t.db), {
      npo_id: npo.id,
      key_id: newest,
      by: null,
    });
    expect(own.owned).toBe(true);
    expect(own.row!.repair_key_ids).toEqual([]);
    expect(own.row!.updated_at).not.toBe(before.updated_at);
  });

  test("a refusal's revoke and its removal from the list are one transaction", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    hosting.lose_next_put_answer(timed_out);
    const lost = await run(hosting, npo.id);
    const [pending] = lost.site.repair_key_ids;

    // a revoker that does not exist fails the revoke, after the list update
    await expect(
      release_repair_key(as_db(t.db), {
        npo_id: npo.id,
        key_id: pending,
        by: "no-such-user",
      })
    ).rejects.toThrow();

    const row = (await get_site(as_db(t.db), npo.id))!;
    expect(row.repair_key_ids).toEqual([pending]);
    expect((await live_keys(npo.id)).map((k) => k.id)).toContain(pending);

    // and the same call that can succeed does both
    await release_repair_key(as_db(t.db), {
      npo_id: npo.id,
      key_id: pending,
      by: null,
    });
    expect((await get_site(as_db(t.db), npo.id))!.repair_key_ids).toEqual([]);
    expect((await live_keys(npo.id)).map((k) => k.id)).not.toContain(pending);
  });

  test("two repairs at once send one new attempt", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    const puts = hosting.count("put_tenant");

    await Promise.all([run(hosting, npo.id), run(hosting, npo.id)]);

    expect(hosting.count("put_tenant")).toBe(puts + 1);
    expect(await sealed_of(npo.id)).not.toBeNull();
  });
});

describe("platform client", () => {
  const stored = async (npo_id: number) => {
    const site = (await get_site(as_db(t.db), npo_id))!;
    return {
      id: site.platform_client_id,
      secret: site.platform_client_secret_sealed
        ? unseal(site.platform_client_secret_sealed)
        : null,
      sealed: site.platform_client_secret_sealed,
    };
  };

  test("an attempt that mints a partner key sends Platform's client and every member with money access", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();

    const r = await run(hosting, npo.id);

    const sent = hosting.stored_platform_clients.get("hope-water")!;
    const body = hosting.calls.find((c) => c.op === "put_tenant")!.body as {
      platform_client: unknown;
      members: Array<{ email: string; money: boolean }>;
    };
    expect(body.platform_client).toEqual(sent);
    expect(body.members.every((m) => m.money === true)).toBe(true);
    expect(body.members).toHaveLength(1);
    // the row keeps the id and the secret sealed: not in the clear
    const kept = await stored(npo.id);
    expect(kept.id).toBe(sent.client_id);
    expect(kept.secret).toBe(sent.client_secret);
    expect(kept.sealed).not.toContain(sent.client_secret);
    expect(JSON.stringify([out, r])).not.toContain(sent.client_secret);
  });

  test("a new attempt replaces the client", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const first = hosting.stored_platform_clients.get("hope-water")!;
    await t.db
      .update(hosted_sites)
      .set({ connector_key_sealed: null })
      .where(eq(hosted_sites.npo_id, npo.id));

    await run(hosting, npo.id);

    const second = hosting.stored_platform_clients.get("hope-water")!;
    expect(second.client_id).not.toBe(first.client_id);
    expect(second.client_secret).not.toBe(first.client_secret);
    const kept = await stored(npo.id);
    expect(kept.id).toBe(second.client_id);
    expect(kept.secret).toBe(second.client_secret);
  });

  test("a repeat that mints no key sends no client and keeps the one there", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const before = await stored(npo.id);
    hosting.calls.length = 0;

    await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(0);
    expect((await stored(npo.id)).id).toBe(before.id);
  });

  test("a refused repair leaves the client the site works with", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const working = await stored(npo.id);
    await t.db
      .update(hosted_sites)
      .set({ connector_key_sealed: null })
      .where(eq(hosted_sites.npo_id, npo.id));
    hosting.fail_next_on(
      "put_tenant",
      () =>
        new HostingError({
          status: 422,
          retryable: false,
          code: "nope",
          message: "nope",
        })
    );

    await run(hosting, npo.id);

    expect((await stored(npo.id)).id).toBe(working.id);
  });

  test("a live site with no client gets one on a new attempt", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await t.db
      .update(hosted_sites)
      .set({ platform_client_id: null, platform_client_secret_sealed: null })
      .where(eq(hosted_sites.npo_id, npo.id));

    await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(2);
    expect((await stored(npo.id)).id).toBe(
      hosting.stored_platform_clients.get("hope-water")!.client_id
    );
  });
});

describe("members sent on a repair", () => {
  const sent_members = (hosting: FakeHosting) =>
    (
      hosting.calls.filter((c) => c.op === "put_tenant").at(-1)!.body as {
        members: Array<{ email: string; money: boolean }>;
      }
    ).members;

  test("a repair sends the stored list with each person's own money value, never forcing true", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    expect(sent_members(hosting).every((m) => m.money)).toBe(true);
    await put_members(as_db(t.db), npo.id, 5, [
      { email: "a@hope.test", money: true },
      { email: "b@hope.test", money: false },
    ]);
    await t.db
      .update(hosted_sites)
      .set({ connector_key_sealed: null })
      .where(eq(hosted_sites.npo_id, npo.id));

    await run(hosting, npo.id);

    expect(sent_members(hosting)).toEqual([
      { email: "a@hope.test", money: true },
      { email: "b@hope.test", money: false },
    ]);
  });

  test("a site that has sent no list is given Platform's team, everyone with money", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await t.db
      .update(hosted_sites)
      .set({ connector_key_sealed: null })
      .where(eq(hosted_sites.npo_id, npo.id));

    await run(hosting, npo.id);

    const members = sent_members(hosting);
    expect(members).toHaveLength(1);
    expect(members[0].money).toBe(true);
  });

  test("a nonprofit with no team and no stored list is refused, as before", async () => {
    const npo = await seed_site_npo("hope-water", false);
    await t.db.delete(user_npo_memberships);
    const hosting = new FakeHosting();
    await expect(run(hosting, npo.id)).rejects.toMatchObject({
      code: "no_members",
    });
  });
});

describe("a stored member list and a new site", () => {
  const lists = (npo_id: number) =>
    t.db
      .select()
      .from(partner_members)
      .where(eq(partner_members.npo_id, npo_id));

  test("a list stored before the site existed is removed when the site is first made", async () => {
    const npo = await seed_site_npo("hope-water");
    await put_members(as_db(t.db), npo.id, 99, [
      { email: "old@hope.test", money: true },
    ]);

    await run(new FakeHosting(), npo.id);

    expect(await lists(npo.id)).toEqual([]);
    // the site's first list sets it, whatever its version
    await put_members(as_db(t.db), npo.id, 1, [
      { email: "site@hope.test", money: true },
    ]);
    expect((await lists(npo.id))[0].emails).toEqual(["site@hope.test"]);
  });

  test("a repeat attempt on the existing site keeps the stored list", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await put_members(as_db(t.db), npo.id, 3, [
      { email: "site@hope.test", money: true },
    ]);
    await t.db
      .update(hosted_sites)
      .set({ connector_key_sealed: null })
      .where(eq(hosted_sites.npo_id, npo.id));

    await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(2);
    const [list] = await lists(npo.id);
    expect(list).toMatchObject({ version: 3, emails: ["site@hope.test"] });
  });
});

describe("a live site whose partner key was revoked or is missing", () => {
  const revoke_site_key = async (npo_id: number) => {
    const site = (await get_site(as_db(t.db), npo_id))!;
    await revoke_key(as_db(t.db), {
      id: site.partner_key_id!,
      npo_id,
      revoked_by: null,
    });
  };
  const live_of = (npo_id: number) =>
    sites_with_live_key(as_db(t.db), [npo_id]);

  test("is not ready while its key is revoked, and hosting is not asked", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    expect((await live_of(npo.id)).has(npo.id)).toBe(true);
    expect(await hosted_site_of(as_db(t.db), npo.id)).not.toBeNull();

    await revoke_site_key(npo.id);

    expect((await live_of(npo.id)).has(npo.id)).toBe(false);
    // donors are sent to Platform's own page, not to a site that cannot take
    // the gift
    expect(await hosted_site_of(as_db(t.db), npo.id)).toBeNull();
    expect((await hosted_sites_of(as_db(t.db), [npo.id])).size).toBe(0);
  });

  test("is re-provisioned with a new key sent in an attempt of its own, and ends ready", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const first_partner = hosting.stored_keys.get("hope-water")!;
    await revoke_site_key(npo.id);

    const r = await run(hosting, npo.id);

    const puts = hosting.calls.filter((c) => c.op === "put_tenant");
    expect(puts).toHaveLength(2);
    expect(puts[1].idempotency_key).not.toBe(puts[0].idempotency_key);
    const partner = hosting.stored_keys.get("hope-water")!;
    expect(partner).not.toBe(first_partner);
    // hosting holds a key that works, and it is the one the row names
    const live = await find_live_key(as_db(t.db), partner);
    expect(live?.id).toBe(r.site.partner_key_id);
    expect(await find_live_key(as_db(t.db), first_partner)).toBeNull();
    expect(r.site.state).toBe("live");
    expect(r.ready).toBe(true);
    expect((await live_of(npo.id)).has(npo.id)).toBe(true);
    expect(await hosted_site_of(as_db(t.db), npo.id)).not.toBeNull();
  });

  test("a site with no partner key at all is given one the same way", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const first_partner = hosting.stored_keys.get("hope-water")!;
    await t.db
      .update(hosted_sites)
      .set({ partner_key_id: null })
      .where(eq(hosted_sites.npo_id, npo.id));
    expect((await live_of(npo.id)).has(npo.id)).toBe(false);

    const r = await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(2);
    const partner = hosting.stored_keys.get("hope-water")!;
    expect(partner).not.toBe(first_partner);
    expect((await find_live_key(as_db(t.db), partner))?.id).toBe(
      r.site.partner_key_id
    );
    expect(r.ready).toBe(true);
  });

  test("a rerun once the new key is delivered makes no further call", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await revoke_site_key(npo.id);
    await run(hosting, npo.id);
    hosting.calls.length = 0;

    const r = await run(hosting, npo.id);

    expect(hosting.calls).toHaveLength(0);
    expect(r.ready).toBe(true);
  });

  test("hosting refusing the new key leaves the site not ready, and the next run tries again", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await revoke_site_key(npo.id);
    hosting.fail_next_on(
      "put_tenant",
      () =>
        new HostingError({
          status: 422,
          retryable: false,
          code: "invalid",
          message: "hosting refused the tenant",
        })
    );

    const refused = await run(hosting, npo.id);

    expect(refused.ready).toBe(false);
    expect((await live_of(npo.id)).has(npo.id)).toBe(false);
    // the failed row adopts the tenant hosting still holds, and a tenant whose
    // key is revoked is still not ready
    const adopted = await run(hosting, npo.id);
    expect(adopted.ready).toBe(false);
    const retried = await run(hosting, npo.id);
    expect(retried.ready).toBe(true);
    expect((await live_of(npo.id)).has(npo.id)).toBe(true);
  });
});

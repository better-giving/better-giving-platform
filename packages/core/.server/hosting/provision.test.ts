import { and, eq, sql } from "drizzle-orm";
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
import { retry_delay_s } from "@/queue/registry";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { ensure_partner_tenant, mint_key, seal, unseal } from "../partner/keys";
import { put_members } from "../partner/members";
import { readiness } from "../partner/readiness";
import {
  drain_wallet_writes,
  ensure_wallet_host,
  type IPmdClient,
  list_wallet_hosts,
  put_wallet_hosts,
} from "../partner/wallet-hosts";
import { create_endpoint } from "../partner/webhook-endpoints";
import type { ISendRequest, ISendResult } from "../partner/webhook-send";
import type { Db } from "../pg/db";
import type { DbOrTx } from "../pg/queries/helpers";
import { user } from "../pg/schema/auth";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import {
  partner_events,
  partner_keys,
  partner_members,
  partner_tenants,
  partner_wallet_host_npos,
  partner_wallet_hosts,
  partner_webhook_deliveries,
  partner_webhook_endpoints,
} from "../pg/schema/partner";
import { registrations } from "../pg/schema/registration";
import { user_npo_memberships } from "../pg/schema/user";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";
import {
  HostingError,
  HostingOffError,
  type IInvitation,
  PUT_TENANT_TIMEOUT_MS,
} from "./client";
import { FakeHosting } from "./fake";
import { site_host } from "./label";
import { events_url, provision_site } from "./provision";
import {
  ATTEMPT_LEASE_SECONDS,
  get_site,
  release_repair_key,
  reserve_site,
  update_site_if_unchanged,
} from "./registry";
import { refresh_site } from "./sites";

let t: TestDb;
const as_db = (x: unknown) => x as DbOrTx;

// a concurrent write's stamp, as `next_stamp` in registry.ts moves it: `now()`
// alone can equal the row's stamp on the test database's 1 ms clock, and the
// guarded write would read the row as unchanged and overwrite it
const moved_stamp = sql`greatest(now(), ${hosted_sites.updated_at} + interval '1 millisecond')`;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

let out: string[];

beforeEach(async () => {
  await t.db.delete(partner_members);
  await t.db.delete(partner_wallet_host_npos);
  await t.db.delete(partner_wallet_hosts);
  await t.db.delete(hosted_sites);
  await t.db.delete(partner_webhook_deliveries);
  await t.db.delete(partner_webhook_endpoints);
  await t.db.delete(partner_events);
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

/** the join links the row holds, unsealed */
const held_links = async (npo_id: number): Promise<IInvitation[]> => {
  const sealed = (await get_site(as_db(t.db), npo_id))?.join_links_sealed;
  return sealed ? JSON.parse(unseal(sealed)) : [];
};

const keys = (npo_id: number) =>
  t.db.select().from(partner_keys).where(eq(partner_keys.npo_id, npo_id));
const endpoints = (npo_id: number) =>
  t.db
    .select()
    .from(partner_webhook_endpoints)
    .where(eq(partner_webhook_endpoints.npo_id, npo_id));

describe("first provision", () => {
  test("creates one row, ensures partner_tenants without minting a partner key, and calls put_tenant", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();

    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("live");
    expect(r.site.label).toBe("hope-water");
    expect(r.site.version).toBe("1.0.0");
    expect(r.ready).toBe(true);
    expect(await t.db.select().from(hosted_sites)).toHaveLength(1);
    expect(hosting.count("put_tenant")).toBe(1);
    expect(r.site.partner_key_id).toBeNull();
    expect(await keys(npo.id)).toHaveLength(0);
    const [tenant] = await t.db
      .select()
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, npo.id));
    expect(tenant).toBeDefined();
    const body = hosting.calls.find((c) => c.op === "put_tenant")!
      .body as Record<string, unknown>;
    expect(body).not.toHaveProperty("partner_key");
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
      ein: npo.registration_number,
    });
    expect(body.members).toEqual([
      { email: expect.stringContaining("@hope.test"), money: true },
    ]);
  });

  test("the staff user who ran it is recorded on the event endpoint it creates", async () => {
    const npo = await seed_site_npo("hope-water");
    const staff = (await seed_user(t.db, "staff@bg.test"))!;

    await provision_site({
      db: as_db(t.db),
      hosting: new FakeHosting(),
      npo_id: npo.id,
      by: staff.id,
      send: send_204 as never,
    });

    const [ep] = await endpoints(npo.id);
    expect(ep.created_by).toBe(staff.id);
    expect(await keys(npo.id)).toHaveLength(0);
  });

  test("a run with no staff user records no creator on the event endpoint", async () => {
    const npo = await seed_site_npo("hope-water");
    await run(new FakeHosting(), npo.id);
    expect((await endpoints(npo.id))[0].created_by).toBeNull();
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

  // a fiscally sponsored project's key fills the unique registration_number
  // column; it is not an ein
  test("a project key is not sent as an ein", async () => {
    const npo = (await seed_npo(t.db, {
      slug: "sponsored-project",
      registration_number: "project:00000000-0000-4000-8000-000000000000",
    }))!;
    const u = (await seed_user(t.db, "project@hope.test"))!;
    await t.db
      .insert(user_npo_memberships)
      .values({ user_id: u.id, npo_id: npo.id });
    const hosting = new FakeHosting();

    await run(hosting, npo.id);

    const body = hosting.calls.find((c) => c.op === "put_tenant")!.body as {
      org: unknown;
    };
    expect(body.org).toMatchObject({ ein: null });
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
  test("a provision beside one whose creation is in flight keeps that run's credentials", async () => {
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
    expect(unseal(first.site.connector_key_sealed!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
  });

  test("an attempt older than its lease is replaced with fresh credentials", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const real = hosting.put_tenant.bind(hosting);
    hosting.put_tenant = async () => {
      throw new Error("process died");
    };
    await expect(run(hosting, npo.id)).rejects.toThrow("process died");
    const dead = (await get_site(as_db(t.db), npo.id))!.platform_client_id;
    hosting.put_tenant = real;

    // inside the lease the abandoned attempt still looks owned
    expect((await run(hosting, npo.id)).site.state).toBe("creating");
    expect(hosting.count("get_tenant")).toBe(2);
    expect((await get_site(as_db(t.db), npo.id))!.platform_client_id).toBe(
      dead
    );

    await age_attempt(npo.id);
    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("live");
    expect(r.site.platform_client_id).not.toBe(dead);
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
  test("a ready site hosting lost needs endpoint test again, ready only on a 204 test", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    expect((await run(hosting, npo.id)).ready).toBe(true);

    hosting.lose_tenant("hope-water");
    const lost = await refresh_site(as_db(t.db), hosting, npo.id);
    expect(lost?.state).toBe("failed");
    expect(lost?.ready_at).toBeNull();

    const failed_test = await run(hosting, npo.id, { transport: answer(500) });
    expect(failed_test.site.state).toBe("live");
    expect(failed_test.ready).toBe(false);
    expect(failed_test.site.ready_at).toBeNull();
    expect(hosting.count("put_tenant")).toBe(2);

    const done = await run(hosting, npo.id);
    expect(done.ready).toBe(true);
    expect(done.site.ready_at).not.toBeNull();
    expect(hosting.count("put_tenant")).toBe(2);
  });
});

describe("attempt-scoped idempotency keys", () => {
  const put_keys = (h: FakeHosting) =>
    h.calls.filter((c) => c.op === "put_tenant").map((c) => c.idempotency_key);

  test("a re-provisioned site hosting lost is a new request that receives new credentials and ends ready", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const first_connector = hosting.stored_connector_keys.get("hope-water")!;

    hosting.lose_tenant("hope-water");
    expect((await refresh_site(as_db(t.db), hosting, npo.id))?.state).toBe(
      "failed"
    );
    const r = await run(hosting, npo.id);

    expect(r.ready).toBe(true);
    expect(r.site.state).toBe("live");
    expect(hosting.tenants.has("hope-water")).toBe(true);
    const sent = hosting.stored_connector_keys.get("hope-water")!;
    expect(sent).not.toBe(first_connector);
    const [a, b] = put_keys(hosting);
    expect(a).not.toBe(b);
    expect(unseal(r.site.connector_key_sealed!)).toBe(sent);
  });

  test("a rerun inside the lease sends nothing; past it, a new request carrying replacement credentials", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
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
    const first_connector = hosting.stored_connector_keys.get("hope-water")!;

    await run(hosting, npo.id);
    expect(put_keys(hosting)).toHaveLength(1);

    await age_attempt(npo.id);
    await run(hosting, npo.id);

    const [a, b] = put_keys(hosting);
    expect(put_keys(hosting)).toHaveLength(2);
    expect(b).not.toBe(a);
    const sent = hosting.stored_connector_keys.get("hope-water")!;
    expect(sent).not.toBe(first_connector);
    const row = (await get_site(as_db(t.db), npo.id))!;
    expect(unseal(row.connector_key_sealed!)).toBe(sent);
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
    expect(r.site.platform_client_id).toBe(
      replacement?.site.platform_client_id
    );
    expect(r.site.ready_at).toBeNull();
  });
});

describe("rerun", () => {
  test("on a live ready site makes no call and mints nothing", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const first = await run(hosting, npo.id);
    const calls = hosting.calls.length;

    const r = await run(hosting, npo.id);

    expect(r.ready).toBe(true);
    expect(hosting.calls).toHaveLength(calls);
    expect(r.site.platform_client_id).toBe(first.site.platform_client_id);
  });

  test("after a crash between claim and create ends with one tenant and matching credentials", async () => {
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
    expect(mid?.connector_key_sealed).toBeTruthy();
    hosting.put_tenant = real;
    await age_attempt(npo.id);

    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("live");
    expect(hosting.tenants.size).toBe(1);
    expect(r.site.platform_client_id).not.toBe(mid?.platform_client_id);
    expect(unseal(r.site.connector_key_sealed!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
  });

  const live_tenant = (npo_id: number) => ({
    label: "hope-water",
    host: "hope-water.better.giving",
    npo_id,
    state: "live" as const,
    version: "2.3.0",
    migration: "0007_x",
    release_id: "rel-1",
    error: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  });

  test("a live tenant hosting holds for a site that never opened is provisioned again, so its join links arrive", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.tenants.set("hope-water", live_tenant(npo.id));

    const r = await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(1);
    expect(r.ready).toBe(true);
    expect(r.site.opened_at).not.toBeNull();
    expect(await keys(npo.id)).toHaveLength(0);
    const links = await held_links(npo.id);
    expect(links.map((l) => l.email)).toEqual([`admin-${n}@hope.test`]);
    expect(links[0].join_url).toBe(
      hosting.join_links.get("hope-water")?.get(`admin-${n}@hope.test`)
    );
  });

  test("a live tenant hosting holds for a site that has opened is adopted with no put", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    // a refresh saw the site fail, and hosting has since brought it back
    await t.db
      .update(hosted_sites)
      .set({ state: "failed", ready_at: null })
      .where(eq(hosted_sites.npo_id, npo.id));
    hosting.tenants.set("hope-water", live_tenant(npo.id));

    const r = await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(1);
    expect(r.site.state).toBe("live");
    expect(r.site.version).toBe("2.3.0");
    expect(r.ready).toBe(true);
    const [tenant_row] = await t.db
      .select()
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, npo.id));
    expect(tenant_row).toBeDefined();
  });

  test("adopting a paused tenant makes no put_tenant call and still ensures a partner_tenants row", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.tenants.set("hope-water", {
      label: "hope-water",
      host: "hope-water.better.giving",
      npo_id: npo.id,
      state: "paused",
      version: "1.0.0",
      migration: "0001_init",
      release_id: null,
      error: null,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    });

    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("paused");
    expect(r.ready).toBe(false);
    expect(hosting.count("put_tenant")).toBe(0);
    expect(await endpoints(npo.id)).toHaveLength(0);
    const [tenant_row] = await t.db
      .select()
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, npo.id));
    expect(tenant_row).toBeDefined();
  });

  test("resuming a creating tenant for the same nonprofit calls put_tenant and finishes live", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.tenants.set("hope-water", {
      label: "hope-water",
      host: "hope-water.better.giving",
      npo_id: npo.id,
      state: "creating",
      version: null,
      migration: null,
      release_id: null,
      error: null,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    });

    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("live");
    expect(r.ready).toBe(true);
    expect(hosting.count("put_tenant")).toBe(1);
    expect(unseal(r.site.connector_key_sealed!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
    expect(r.site.platform_client_id).toBe(
      hosting.stored_platform_clients.get("hope-water")!.client_id
    );
    const [tenant_row] = await t.db
      .select()
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, npo.id));
    expect(tenant_row).toBeDefined();
  });

  test("resuming a failed tenant for the same nonprofit calls put_tenant with fresh credentials and clears the error", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.create_state = "failed";
    hosting.create_error = {
      code: "provisioning_refused",
      message: "site refused first facts",
    };

    const first = await run(hosting, npo.id);
    expect(first.site.state).toBe("failed");
    expect(first.site.last_error).toBe(
      "provisioning_refused: site refused first facts"
    );
    expect(first.ready).toBe(false);
    const first_key = hosting.stored_attempt_keys.get("hope-water")!;
    const first_connector = hosting.stored_connector_keys.get("hope-water")!;

    hosting.create_state = "live";
    hosting.create_error = null;
    const resumed = await run(hosting, npo.id);

    expect(resumed.site.state).toBe("live");
    expect(resumed.site.last_error).toBeNull();
    expect(resumed.ready).toBe(true);
    expect(hosting.count("put_tenant")).toBe(2);
    const second_key = hosting.stored_attempt_keys.get("hope-water")!;
    expect(second_key).not.toBe(first_key);
    const second_connector = hosting.stored_connector_keys.get("hope-water")!;
    expect(second_connector).not.toBe(first_connector);
    expect(unseal(resumed.site.connector_key_sealed!)).toBe(second_connector);
    expect(resumed.site.platform_client_id).toBe(
      hosting.stored_platform_clients.get("hope-water")!.client_id
    );
  });

  test("a timed-out create that left hosting in creating waits inside the lease, then resumes past it with a replacement attempt key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.create_state = "creating";
    hosting.lose_next_put_answer(timed_out);

    const first = await run(hosting, npo.id);
    expect(first.site.state).toBe("creating");
    expect(first.site.last_error).toBe("hosting timed out");
    expect(first.ready).toBe(false);
    expect(hosting.tenants.get("hope-water")?.state).toBe("creating");
    const first_attempt_key = hosting.stored_attempt_keys.get("hope-water")!;
    const first_connector = hosting.stored_connector_keys.get("hope-water")!;
    const first_client_id = first.site.platform_client_id!;
    const first_updated_at = first.site.updated_at;

    // inside the lease, a retry sees hosting's creating tenant without
    // starting a racing put_tenant or extending the lease
    hosting.create_state = "live";
    const during_lease = await run(hosting, npo.id);
    expect(during_lease.site.state).toBe("creating");
    expect(during_lease.ready).toBe(false);
    expect(hosting.count("put_tenant")).toBe(1);
    expect(during_lease.site.platform_client_id).toBe(first_client_id);
    expect(during_lease.site.updated_at).toBe(first_updated_at);

    // past the lease, a retry resumes via put_tenant with a new attempt key
    // and replacement credentials, matching hosting's attempt_key replacement rule
    await age_attempt(npo.id);
    const resumed = await run(hosting, npo.id);
    expect(resumed.site.state).toBe("live");
    expect(resumed.site.last_error).toBeNull();
    expect(resumed.ready).toBe(true);
    expect(hosting.count("put_tenant")).toBe(2);
    const second_attempt_key = hosting.stored_attempt_keys.get("hope-water")!;
    expect(second_attempt_key).not.toBe(first_attempt_key);
    const second_connector = hosting.stored_connector_keys.get("hope-water")!;
    expect(second_connector).not.toBe(first_connector);
    expect(unseal(resumed.site.connector_key_sealed!)).toBe(second_connector);
    expect(resumed.site.platform_client_id).toBe(
      hosting.stored_platform_clients.get("hope-water")!.client_id
    );
  });

  test("a timed-out create whose hosting tenant became failed waits inside the lease, then resumes past it", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.create_state = "failed";
    hosting.create_error = {
      code: "migration_failed",
      message: "d1 migration failed",
    };
    hosting.lose_next_put_answer(timed_out);

    const first = await run(hosting, npo.id);
    expect(first.site.state).toBe("creating");
    expect(first.site.last_error).toBe("hosting timed out");
    const first_attempt_key = hosting.stored_attempt_keys.get("hope-water")!;
    const first_client_id = first.site.platform_client_id!;

    hosting.create_state = "live";
    hosting.create_error = null;
    const during_lease = await run(hosting, npo.id);
    expect(during_lease.site.state).toBe("creating");
    expect(during_lease.ready).toBe(false);
    expect(hosting.count("put_tenant")).toBe(1);
    expect(during_lease.site.platform_client_id).toBe(first_client_id);

    await age_attempt(npo.id);
    const resumed = await run(hosting, npo.id);
    expect(resumed.site.state).toBe("live");
    expect(resumed.site.last_error).toBeNull();
    expect(resumed.ready).toBe(true);
    expect(hosting.count("put_tenant")).toBe(2);
    expect(hosting.stored_attempt_keys.get("hope-water")).not.toBe(
      first_attempt_key
    );
    expect(unseal(resumed.site.connector_key_sealed!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
  });

  test("a timed-out create whose hosting tenant became paused is adopted inside the lease without put_tenant", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.create_state = "paused";
    hosting.lose_next_put_answer(timed_out);

    const first = await run(hosting, npo.id);
    expect(first.site.state).toBe("creating");

    const adopted = await run(hosting, npo.id);
    expect(adopted.site.state).toBe("paused");
    expect(adopted.ready).toBe(false);
    expect(hosting.count("put_tenant")).toBe(1);
  });

  test("a 90 s cold-provision timeout keeps its original lease window so the first queue retry resumes instead of skipping", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const npo = await seed_site_npo("hope-water");
      const hosting = new FakeHosting();
      hosting.create_state = "creating";
      const timeout_s = PUT_TENANT_TIMEOUT_MS / 1000;
      const retry_1_s = retry_delay_s("hosted-site-provision", 1);
      expect(timeout_s + retry_1_s).toBeGreaterThan(ATTEMPT_LEASE_SECONDS);

      // cold D1 + migrations + Worker upload runs for the full 90 s put_tenant
      // timeout before aborting: fail() must record last_error without jumping
      // updated_at to now(), otherwise the 120 s lease would restart at t=90 s
      const orig_put = hosting.put_tenant.bind(hosting);
      let first_call = true;
      let pre_fail_row: Awaited<ReturnType<typeof get_site>> = null;
      hosting.put_tenant = async (...put_args) => {
        if (first_call) {
          first_call = false;
          pre_fail_row = await get_site(as_db(t.db), npo.id);
          await orig_put(...put_args);
          vi.setSystemTime(Date.now() + PUT_TENANT_TIMEOUT_MS);
          throw timed_out();
        }
        return orig_put(...put_args);
      };

      const first = await run(hosting, npo.id);
      expect(first.site.state).toBe("creating");
      expect(first.site.last_error).toBe("hosting timed out");
      expect(hosting.count("put_tenant")).toBe(1);
      // keep_lease still advances updated_at by 1 ms so a stale CAS writer
      // holding the pre-failure row cannot overwrite last_error
      expect(
        await update_site_if_unchanged(as_db(t.db), pre_fail_row!, {
          last_error: "stale",
        })
      ).toBeNull();

      // 15 s after the timeout (105 s into the 120 s lease): still inside the
      // grace window, so no racing put_tenant starts
      const grace_s = 15;
      vi.setSystemTime(Date.now() + grace_s * 1000);
      hosting.create_state = "live";
      const during_grace = await run(hosting, npo.id);
      expect(during_grace.site.state).toBe("creating");
      expect(hosting.count("put_tenant")).toBe(1);

      // when the first queue retry lands (retry_1_s after the timeout, past the
      // 120 s lease measured from claim time), provision resumes via put_tenant
      vi.setSystemTime(Date.now() + (retry_1_s - grace_s) * 1000);
      const resumed = await run(hosting, npo.id);
      expect(resumed.site.state).toBe("live");
      expect(resumed.site.last_error).toBeNull();
      expect(resumed.ready).toBe(true);
      expect(hosting.count("put_tenant")).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("finish_endpoint refuses to mark ready or opened when credentials are cleared during test.ping", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();

    const r = await run(hosting, npo.id, {
      transport: async () => {
        await t.db
          .update(hosted_sites)
          .set({ connector_key_sealed: null })
          .where(eq(hosted_sites.npo_id, npo.id));
        return { ok: true, status: 204, excerpt: "", reason: null };
      },
    });

    expect(r.ready).toBe(false);
    expect(r.site.ready_at).toBeNull();
    expect(r.site.opened_at).toBeNull();
  });

  test.each(["creating", "failed", "paused"] as const)(
    "a %s tenant held for another nonprofit is rejected as label_taken with no put_tenant",
    async (state) => {
      const npo = await seed_site_npo("hope-water");
      const other = await seed_site_npo("other-org");
      const hosting = new FakeHosting();
      hosting.tenants.set("hope-water", {
        label: "hope-water",
        host: "hope-water.better.giving",
        npo_id: other.id,
        state,
        version: null,
        migration: null,
        release_id: null,
        error:
          state === "failed"
            ? { code: "migration_failed", message: "boom" }
            : null,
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
    }
  );

  test("a put_tenant returning creating records creating without registering an endpoint", async () => {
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
  test("two provisions at once leave one tenant with matching credentials", async () => {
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

    expect(hosting.count("put_tenant")).toBe(1);
    const site = await get_site(as_db(t.db), npo.id);
    expect(unseal(site!.connector_key_sealed!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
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
  test("a timed-out create hosting carried out waits out its lease, then is provisioned again so the newest join link arrives", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    hosting.lose_next_put_answer(timed_out);
    // hosting is still finishing the create, so its reads miss the tenant
    hosting.hide_from_get = true;

    const first = await run(hosting, npo.id);
    expect(first.site.state).toBe("creating");
    expect(first.site.last_error).toBe("hosting timed out");
    const in_flight_client = first.site.platform_client_id;

    const retry = await run(hosting, npo.id);
    expect(retry.site.state).toBe("creating");
    expect(retry.site.platform_client_id).toBe(in_flight_client);
    expect(hosting.count("put_tenant")).toBe(1);

    // the tenant is live now, but the answer with its link was lost: inside
    // the lease the run waits rather than adopt it
    hosting.hide_from_get = false;
    const waiting = await run(hosting, npo.id);
    expect(waiting.site.state).toBe("creating");
    expect(hosting.count("put_tenant")).toBe(1);

    await age_attempt(npo.id);
    const settled = await run(hosting, npo.id);
    expect(settled.site.state).toBe("live");
    expect(settled.ready).toBe(true);
    expect(hosting.count("put_tenant")).toBe(2);
    expect(unseal(settled.site.connector_key_sealed!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
    const [link] = await held_links(npo.id);
    expect(link.join_url).toBe(
      hosting.join_links.get("hope-water")?.get(link.email)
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
  });

  test("a retryable error written after a slow put_tenant does not restart the attempt's lease", async () => {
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

      // the attempt's lease expired while put_tenant was out, so the next run
      // replaces it immediately instead of waiting another 120 s
      const after = await run(hosting, npo.id);
      expect(after.site.state).toBe("live");
      expect(after.site.platform_client_id).not.toBe(
        first.site.platform_client_id
      );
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
        .set({ state: "live", updated_at: moved_stamp })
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
        .set({ state: "paused", updated_at: moved_stamp })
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
    // no endpoint was added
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
    // one tenant: the second run did not recreate it
    expect(hosting.count("put_tenant")).toBe(1);
  });

  test("a 200 answer to the test does not count the site ready", async () => {
    const npo = await seed_site_npo("hope-water");
    const r = await run(new FakeHosting(), npo.id, { transport: answer(200) });
    expect(r.ready).toBe(false);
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
  test("no log line, error, result or stored row holds a connector key, client secret or join link", async () => {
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

    const connector = hosting.stored_connector_keys.get("hope-water")!;
    const client = hosting.stored_platform_clients.get("hope-water")!;
    expect(connector).toMatch(/^bgc_/);
    expect(client.client_secret).toMatch(/^bgcs_/);
    const site = await get_site(as_db(t.db), npo.id);
    const seen = JSON.stringify([out, r1, r2, site]);
    expect(seen).not.toContain(connector);
    expect(seen).not.toContain(client.client_secret);
    const [link] = hosting.join_links.get("hope-water")!.values();
    expect(link).toMatch(/^https:\/\/hope-water\.better\.giving\/join\?token=/);
    expect(seen).not.toContain(link);
    expect(r1.site.last_error).toBe("boom");
  });
});

describe("join links", () => {
  const lose_key = (npo_id: number) =>
    t.db
      .update(hosted_sites)
      .set({ connector_key_sealed: null })
      .where(eq(hosted_sites.npo_id, npo_id));

  test("a creation keeps its answer's link for each member, sealed", async () => {
    const npo = await seed_site_npo("hope-water");
    const second = (await seed_user(t.db, `second-${n}@hope.test`))!;
    await t.db
      .insert(user_npo_memberships)
      .values({ user_id: second.id, npo_id: npo.id });
    const hosting = new FakeHosting();

    await run(hosting, npo.id);

    const working = hosting.join_links.get("hope-water")!;
    const links = await held_links(npo.id);
    expect(links).toHaveLength(2);
    for (const l of links) expect(l.join_url).toBe(working.get(l.email));
    const row = await get_site(as_db(t.db), npo.id);
    expect(row?.join_links_sealed).not.toContain("join?token");
  });

  test("a repair's newer link replaces the held one", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const [before] = await held_links(npo.id);
    await lose_key(npo.id);

    await run(hosting, npo.id);

    const [after] = await held_links(npo.id);
    expect(after.email).toBe(before.email);
    expect(after.join_url).not.toBe(before.join_url);
    expect(after.join_url).toBe(
      hosting.join_links.get("hope-water")?.get(after.email)
    );
  });

  test("an answer with no links, as a replay gives, keeps the links still held", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const before = await held_links(npo.id);
    await lose_key(npo.id);
    const real = hosting.put_tenant.bind(hosting);
    hosting.put_tenant = async (...a) => ({
      ...(await real(...a)),
      invitations: [],
    });

    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("live");
    expect(await held_links(npo.id)).toEqual(before);
  });

  test("an expired link is not kept", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const real = hosting.put_tenant.bind(hosting);
    hosting.put_tenant = async (...a) => {
      const answer = await real(...a);
      return {
        ...answer,
        invitations: answer.invitations.map((l) => ({
          ...l,
          expires_at: "2026-01-01T00:00:00.000Z",
        })),
      };
    };

    await run(hosting, npo.id);

    expect((await get_site(as_db(t.db), npo.id))?.join_links_sealed).toBeNull();
  });

  test("a create answer that arrives after a newer attempt owns the row keeps none of its links", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const real = hosting.put_tenant.bind(hosting);
    hosting.put_tenant = async (...a) => {
      const answer = await real(...a);
      // a newer attempt took the row while this answer was out
      await t.db
        .update(hosted_sites)
        .set({ connector_key_sealed: "sealed-by-a-newer-attempt" })
        .where(eq(hosted_sites.npo_id, npo.id));
      return answer;
    };

    await run(hosting, npo.id);

    expect((await get_site(as_db(t.db), npo.id))?.join_links_sealed).toBeNull();
  });

  const seal_links = (links: IInvitation[]) => seal(JSON.stringify(links));

  test("a newer link replaces a held one for the same member whatever the email's case, and a member it does not name keeps theirs", async () => {
    const npo = await seed_site_npo("hope-water");
    const second = (await seed_user(t.db, `second-${n}@hope.test`))!;
    await t.db
      .insert(user_npo_memberships)
      .values({ user_id: second.id, npo_id: npo.id });
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const [first_link, second_link] = await held_links(npo.id);
    await t.db
      .update(hosted_sites)
      .set({
        join_links_sealed: seal_links([
          { ...first_link, email: first_link.email.toUpperCase() },
          second_link,
        ]),
      })
      .where(eq(hosted_sites.npo_id, npo.id));
    await lose_key(npo.id);
    // the repair's answer names only the first member
    const real = hosting.put_tenant.bind(hosting);
    hosting.put_tenant = async (...a) => {
      const answer = await real(...a);
      return {
        ...answer,
        invitations: answer.invitations.filter(
          (l) => l.email === first_link.email
        ),
      };
    };

    await run(hosting, npo.id);

    const after = await held_links(npo.id);
    expect(after).toHaveLength(2);
    const replaced = after.find(
      (l) => l.email.toLowerCase() === first_link.email
    )!;
    expect(replaced.join_url).not.toBe(first_link.join_url);
    expect(replaced.join_url).toBe(
      hosting.join_links.get("hope-water")?.get(first_link.email)
    );
    expect(after).toContainEqual(second_link);
  });

  test("links held on a live tenant for a site that never opened are not asked for again", async () => {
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
    await reserve_site(as_db(t.db), {
      npo_id: npo.id,
      slug: npo.slug,
      name: npo.name,
    });
    const held: IInvitation = {
      email: `admin-${n}@hope.test`,
      join_url: "https://hope-water.better.giving/join?token=held",
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    };
    await t.db
      .update(hosted_sites)
      .set({ join_links_sealed: seal_links([held]) })
      .where(eq(hosted_sites.npo_id, npo.id));

    await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(0);
    expect(await held_links(npo.id)).toEqual([held]);
  });

  /** every write that gives the row new links fails, as a run stopped before
   * its links were kept would; the returned function lifts it */
  const refuse_links = async () => {
    await t.db.execute(
      sql.raw(`create or replace function refuse_links() returns trigger
        language plpgsql as $$ begin raise exception 'run stopped'; end $$`)
    );
    await t.db.execute(
      sql.raw(`create trigger refuse_links before update on hosted_sites
        for each row when (new.join_links_sealed is not null
          and new.join_links_sealed is distinct from old.join_links_sealed)
        execute function refuse_links()`)
    );
    return () =>
      t.db.execute(sql.raw("drop trigger refuse_links on hosted_sites"));
  };

  test("a creation stopped before its links are kept leaves no live row, and the next run past the lease brings them", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const allow = await refuse_links();
    let stopped: unknown = null;
    try {
      await run(hosting, npo.id).catch((err: unknown) => {
        stopped = err;
      });
    } finally {
      await allow();
    }

    expect(stopped).not.toBeNull();
    const row = await get_site(as_db(t.db), npo.id);
    expect(row?.state).toBe("creating");
    expect(row?.join_links_sealed).toBeNull();

    await age_attempt(npo.id);
    const r = await run(hosting, npo.id);
    expect(r.site.state).toBe("live");
    const [link] = await held_links(npo.id);
    expect(link.join_url).toBe(
      hosting.join_links.get("hope-water")?.get(link.email)
    );
  });

  test("a repair stopped before its links are kept writes neither its credentials nor its links", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const before = await held_links(npo.id);
    await lose_key(npo.id);
    const allow = await refuse_links();
    let stopped: unknown = null;
    try {
      await run(hosting, npo.id).catch((err: unknown) => {
        stopped = err;
      });
    } finally {
      await allow();
    }

    expect(stopped).not.toBeNull();
    const row = await get_site(as_db(t.db), npo.id);
    expect(row?.connector_key_sealed).toBeNull();
    expect(row?.repair_key_ids).toHaveLength(1);
    expect(await held_links(npo.id)).toEqual(before);
  });

  test("a site a refresh marks failed holds no links", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    expect(await held_links(npo.id)).not.toHaveLength(0);
    hosting.tenants.delete("hope-water");

    const row = await refresh_site(as_db(t.db), hosting, npo.id);

    expect(row?.state).toBe("failed");
    expect(row?.join_links_sealed).toBeNull();
  });

  test("a site whose repair hosting refuses holds no links", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    expect(await held_links(npo.id)).not.toHaveLength(0);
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

    const r = await run(hosting, npo.id);

    expect(r.site.state).toBe("failed");
    expect(r.site.join_links_sealed).toBeNull();
  });
});

describe("connector key", () => {
  const sealed_of = async (npo_id: number) =>
    (await get_site(as_db(t.db), npo_id))!.connector_key_sealed;

  test("is minted in the site's format, sent in put_tenant and stored sealed", async () => {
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
      connector_key: string;
    };
    expect(body.connector_key).toBe(sent);
    expect(body).not.toHaveProperty("partner_key");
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

  test("gets a new attempt that sends replacement credentials and ends with a sealed key", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const first_connector = hosting.stored_connector_keys.get("hope-water")!;
    await lose_key(npo.id);

    const r = await run(hosting, npo.id);

    expect(hosting.count("put_tenant")).toBe(2);
    const [a, b] = hosting.calls
      .filter((c) => c.op === "put_tenant")
      .map((c) => c.idempotency_key);
    expect(b).not.toBe(a);
    const connector = hosting.stored_connector_keys.get("hope-water")!;
    expect(connector).not.toBe(first_connector);
    expect(r.site.state).toBe("live");
    expect(r.ready).toBe(true);
    expect(unseal((await sealed_of(npo.id))!)).toBe(connector);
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
  });

  test("a repair hosting refused leaves no key the site does not hold, and the next provision repairs it", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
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
    expect(failed.site.repair_key_ids).toEqual([]);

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
    const ids = (await get_site(as_db(t.db), npo_id))!.repair_key_ids;
    const last = ids.at(-1)!;
    const [uuid] = last.split("@");
    const expired = `${uuid}@${Math.floor(Date.now() / 1000) - 600}`;
    const updated = [...ids.slice(0, -1), expired];
    await t.db
      .update(hosted_sites)
      .set({ repair_key_ids: updated })
      .where(eq(hosted_sites.npo_id, npo_id));
  };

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
  });

  test("a late reply after a newer repair owns the row writes nothing", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    const put = hosting.put_tenant.bind(hosting);
    let a_connector = "";
    let a_first = true;
    hosting.put_tenant = async (...args) => {
      if (!a_first) return put(...args);
      a_first = false;
      a_connector = args[1].connector_key!;
      // hosting answers A, but the reply is slow: A's lease ends, a refresh
      // marks the row live, and repair B runs to the end first
      const answer = await put(...args);
      await end_lease(npo.id);
      await refresh_site(as_db(t.db), hosting, npo.id);
      await run(hosting, npo.id);
      return answer;
    };

    const a = await run(hosting, npo.id);

    // B's credentials are what hosting holds last and what Platform stores
    const b_connector = hosting.stored_connector_keys.get("hope-water")!;
    expect(b_connector).not.toBe(a_connector);
    expect(unseal((await sealed_of(npo.id))!)).toBe(b_connector);
    expect(a.site.connector_key_sealed).toBe(await sealed_of(npo.id));
    expect((await get_site(as_db(t.db), npo.id))!.repair_key_ids).toEqual([]);
  });

  test("a repair whose reply was lost keeps its pending token, and a later repair settles with the newest credentials", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    hosting.lose_next_put_answer(timed_out);

    const lost = await run(hosting, npo.id);

    expect(lost.site.repair_key_ids).toHaveLength(1);
    expect(await sealed_of(npo.id)).toBeNull();

    // past the lease, once a refresh has marked the site live again
    await end_lease(npo.id);
    await refresh_site(as_db(t.db), hosting, npo.id);
    const later = await run(hosting, npo.id);

    expect(later.site.state).toBe("live");
    expect(later.site.repair_key_ids).toEqual([]);
    expect(unseal((await sealed_of(npo.id))!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
  });

  test("a repair that takes over a lost one and is refused keeps the lost one pending, and the next repair clears it", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    hosting.lose_next_put_answer(timed_out);
    await run(hosting, npo.id);
    await end_lease(npo.id);
    const lost_key = (await get_site(as_db(t.db), npo.id))!.repair_key_ids[0];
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

    await run(hosting, npo.id);
    const later = await run(hosting, npo.id);

    expect(later.site.repair_key_ids).toEqual([]);
    expect(unseal((await sealed_of(npo.id))!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
  });

  test("a creation that replaces a site with a lost repair pending clears it", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    hosting.lose_next_put_answer(timed_out);
    await run(hosting, npo.id);
    // hosting loses the tenant: the next run is a creation, not a repair
    await end_lease(npo.id);
    await age_attempt(npo.id);
    hosting.lose_tenant("hope-water");
    await refresh_site(as_db(t.db), hosting, npo.id);

    const made = await run(hosting, npo.id);

    expect(made.site.repair_key_ids).toEqual([]);
    expect(unseal((await sealed_of(npo.id))!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
  });

  test("a chain of two lost repairs then a successful one clears all pending tokens", async () => {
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
    expect(pending).toHaveLength(2);

    const done = await run(hosting, npo.id);

    expect(done.site.repair_key_ids).toEqual([]);
    expect(unseal((await sealed_of(npo.id))!)).toBe(
      hosting.stored_connector_keys.get("hope-water")
    );
  });

  test("a refusal that arrives after a newer repair owns the row drops only its own token", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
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
    // only B's token is still listed
    expect(row.repair_key_ids).toHaveLength(1);
  });

  test("a refusal that arrives after a newer repair has succeeded leaves the site live with that repair's credentials", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    await lose_key(npo.id);
    const put = hosting.put_tenant.bind(hosting);
    let a_first = true;
    hosting.put_tenant = async (...args) => {
      if (!a_first) return put(...args);
      a_first = false;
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
    expect(row.repair_key_ids).toEqual([]);
  });

  test("releasing a token that is not the newest says so and leaves updated_at alone; the newest says owned and moves it", async () => {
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
      key_id: older.split("@")[0],
      by: null,
    });
    expect(stale.owned).toBe(false);
    expect(stale.row!.repair_key_ids).toEqual([newest]);
    expect(stale.row!.updated_at).toBe(before.updated_at);

    const unlisted = await release_repair_key(as_db(t.db), {
      npo_id: npo.id,
      key_id: older.split("@")[0],
      by: null,
    });
    expect(unlisted.owned).toBe(false);
    expect(unlisted.row!.updated_at).toBe(before.updated_at);

    const own = await release_repair_key(as_db(t.db), {
      npo_id: npo.id,
      key_id: newest.split("@")[0],
      by: null,
    });
    expect(own.owned).toBe(true);
    expect(own.row!.repair_key_ids).toEqual([]);
    expect(own.row!.updated_at).not.toBe(before.updated_at);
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

  test("a new creation sends Platform's client and every member with money access", async () => {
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

  test("a repeat on a live site with credentials sends no client and keeps the one there", async () => {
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

describe("in-flight repair and legacy partner key cleanup", () => {
  test("a retry while a repair is in flight does not adopt hosting's live tenant or mark it ready, and re-enters repair once the lease expires", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    // drop connector key so the live site needs repair
    await t.db
      .update(hosted_sites)
      .set({ connector_key_sealed: null, ready_at: null })
      .where(eq(hosted_sites.npo_id, npo.id));

    // first repair times out after moving the row to creating + repair_key_ids
    hosting.fail_next_on(
      "put_tenant",
      () =>
        new HostingError({
          status: null,
          code: "unreachable",
          message: "timeout",
          retryable: true,
        })
    );
    const timed_out = await run(hosting, npo.id);
    expect(timed_out.site.state).toBe("creating");
    expect(timed_out.site.repair_key_ids).toHaveLength(1);
    expect(timed_out.ready).toBe(false);

    // immediate retry inside the lease must NOT adopt hosting's live tenant
    const during_lease = await run(hosting, npo.id);
    expect(during_lease.site.state).toBe("creating");
    expect(during_lease.site.ready_at).toBeNull();
    expect(during_lease.ready).toBe(false);
    expect(during_lease.site.repair_key_ids).toHaveLength(1);
    expect(hosting.count("put_tenant")).toBe(2);

    // once the repair token is past the lease, a retry runs a fresh repair
    const expired_epoch = Math.floor(Date.now() / 1000) - 300;
    const old_uuid = timed_out.site.repair_key_ids[0].split("@")[0];
    await t.db
      .update(hosted_sites)
      .set({ repair_key_ids: [`${old_uuid}@${expired_epoch}`] })
      .where(eq(hosted_sites.npo_id, npo.id));

    const repaired = await run(hosting, npo.id);
    expect(repaired.site.state).toBe("live");
    expect(repaired.ready).toBe(true);
    expect(repaired.site.connector_key_sealed).toBeTruthy();
    expect(repaired.site.repair_key_ids).toEqual([]);
    expect(hosting.count("put_tenant")).toBe(3);
  });

  test("repairing a legacy site revokes partner_key_id and legacy repair_key_ids on success, and keeps partner_key_id on 422 refusal", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    await run(hosting, npo.id);
    const legacy_main = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: null,
    });
    const legacy_repair = await mint_key(as_db(t.db), {
      npo_id: npo.id,
      minted_by: null,
    });
    await t.db
      .update(hosted_sites)
      .set({
        connector_key_sealed: null,
        partner_key_id: legacy_main.id,
        repair_key_ids: [legacy_repair.id],
      })
      .where(eq(hosted_sites.npo_id, npo.id));
    // age legacy_repair so it is past the 120s lease
    await t.db
      .update(partner_keys)
      .set({ created_at: sql`now() - interval '10 minutes'` })
      .where(eq(partner_keys.id, legacy_repair.id));

    // a 422 refusal leaves legacy_main unrevoked
    hosting.fail_next_on(
      "put_tenant",
      () =>
        new HostingError({
          status: 422,
          code: "invalid",
          message: "bad",
          retryable: false,
        })
    );
    const refused = await run(hosting, npo.id);
    expect(refused.site.state).toBe("failed");
    const [still_live] = await t.db
      .select()
      .from(partner_keys)
      .where(eq(partner_keys.id, legacy_main.id));
    expect(still_live.revoked_at).toBeNull();

    // restore live state and run a successful repair
    await t.db
      .update(hosted_sites)
      .set({ state: "live" })
      .where(eq(hosted_sites.npo_id, npo.id));
    const fixed = await run(hosting, npo.id);
    expect(fixed.site.state).toBe("live");
    expect(fixed.site.partner_key_id).toBeNull();
    expect(fixed.site.repair_key_ids).toEqual([]);
    const rows = await keys(npo.id);
    for (const row of rows) {
      expect(row.revoked_at).not.toBeNull();
    }
  });
});

describe("initial readiness delivery", () => {
  const capture = (status_for?: (type: string) => number) => {
    const sent: Array<{ url: string; payload: Record<string, unknown> }> = [];
    const transport = async (req: ISendRequest): Promise<ISendResult> => {
      const payload = JSON.parse(req.body) as Record<string, unknown>;
      sent.push({ url: req.url, payload });
      const status = status_for ? status_for(String(payload.type)) : 204;
      return { status, reason: null, excerpt: "" };
    };
    return { sent, transport };
  };

  test("delivers availability.changed immediately for a fresh revision=0 nonprofit", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const { sent, transport } = capture();
    const ready_when_sent: boolean[] = [];
    const observing = async (req: ISendRequest): Promise<ISendResult> => {
      ready_when_sent.push(
        Boolean((await get_site(as_db(t.db), npo.id))?.ready_at)
      );
      return transport(req);
    };

    const r = await run(hosting, npo.id, { transport: observing });

    expect(r.ready).toBe(true);
    expect(sent.map((s) => s.payload.type)).toEqual([
      "test.ping",
      "availability.changed",
    ]);
    // ready_at is stamped only after test.ping succeeds and before inline push
    expect(ready_when_sent).toEqual([false, true]);
    const avail = sent[1]!;
    expect(avail.url).toBe(events_url(r.site.label));
    expect(avail.payload.data).toMatchObject({
      revision: 1,
      charges_enabled: true,
    });
    const [ep] = await endpoints(npo.id);
    const [delivery] = await t.db
      .select()
      .from(partner_webhook_deliveries)
      .where(
        and(
          eq(partner_webhook_deliveries.endpoint_id, ep!.id),
          eq(partner_webhook_deliveries.event_id, String(avail.payload.id))
        )
      );
    expect(delivery).toMatchObject({
      event_type: "availability.changed",
      result: "delivered",
      attempts: 1,
    });
  });

  test("delivers a pre-existing availability.changed emitted before the webhook endpoint was created", async () => {
    const npo = await seed_site_npo("hope-water");
    await ensure_partner_tenant(as_db(t.db), npo.id);
    await ensure_wallet_host(as_db(t.db), npo.id, site_host("hope-water"));
    const prior = await readiness(as_db(t.db), npo.id, { push: false });
    expect(prior.revision).toBe(1);
    const [existing] = await t.db
      .select()
      .from(partner_events)
      .where(
        and(
          eq(partner_events.npo_id, npo.id),
          eq(partner_events.dedupe_key, "availability:1")
        )
      );
    expect(existing).toBeDefined();
    // guarantee the event strictly predates the endpoint row created during provision
    await t.db
      .update(partner_events)
      .set({ created_at: sql`now() - interval '1 hour'` })
      .where(eq(partner_events.id, existing!.id));

    const hosting = new FakeHosting();
    const { sent, transport } = capture();

    const r = await run(hosting, npo.id, { transport });

    expect(r.ready).toBe(true);
    expect(sent.map((s) => s.payload.type)).toEqual([
      "test.ping",
      "availability.changed",
    ]);
    expect(sent[1]!.payload.id).toBe(existing!.id);
    expect(sent[1]!.payload.data).toMatchObject({ revision: 1 });
    const [ep] = await endpoints(npo.id);
    const [delivery] = await t.db
      .select()
      .from(partner_webhook_deliveries)
      .where(
        and(
          eq(partner_webhook_deliveries.endpoint_id, ep!.id),
          eq(partner_webhook_deliveries.event_id, existing!.id)
        )
      );
    expect(delivery).toMatchObject({
      event_type: "availability.changed",
      result: "delivered",
      attempts: 1,
    });
  });

  test("recovers and delivers availability.changed when the current revision's event row was pruned", async () => {
    const npo = await seed_site_npo("hope-water");
    await ensure_partner_tenant(as_db(t.db), npo.id);
    await ensure_wallet_host(as_db(t.db), npo.id, site_host("hope-water"));
    const prior = await readiness(as_db(t.db), npo.id, { push: false });
    expect(prior.revision).toBe(1);
    await t.db.delete(partner_events).where(eq(partner_events.npo_id, npo.id));

    const hosting = new FakeHosting();
    const { sent, transport } = capture();

    const r = await run(hosting, npo.id, { transport });

    expect(r.ready).toBe(true);
    expect(sent.map((s) => s.payload.type)).toEqual([
      "test.ping",
      "availability.changed",
    ]);
    expect(sent[1]!.payload.data).toMatchObject({ revision: 1 });
    const [recovered] = await t.db
      .select()
      .from(partner_events)
      .where(
        and(
          eq(partner_events.npo_id, npo.id),
          eq(partner_events.dedupe_key, "availability:1")
        )
      );
    expect(recovered?.id).toBe(sent[1]!.payload.id);
  });

  test("leaves ready=true and a retrying delivery row when immediate availability push transiently fails", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const { sent, transport } = capture((type) =>
      type === "test.ping" ? 204 : 500
    );

    const r = await run(hosting, npo.id, { transport });

    expect(r.ready).toBe(true);
    expect(r.site.ready_at).not.toBeNull();
    expect(r.site.last_error).toBeNull();
    expect(sent.map((s) => s.payload.type)).toEqual([
      "test.ping",
      "availability.changed",
    ]);
    const [ep] = await endpoints(npo.id);
    const [delivery] = await t.db
      .select()
      .from(partner_webhook_deliveries)
      .where(
        and(
          eq(partner_webhook_deliveries.endpoint_id, ep!.id),
          eq(partner_webhook_deliveries.event_id, String(sent[1]!.payload.id))
        )
      );
    expect(delivery).toMatchObject({
      event_type: "availability.changed",
      result: "retrying",
      attempts: 1,
      last_status: 500,
    });
  });

  test("concurrent finish_endpoint runs push availability.changed only once", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    // first run leaves the site live but unready (test.ping failed)
    const unready = await run(hosting, npo.id, { transport: answer(500) });
    expect(unready.site.state).toBe("live");
    expect(unready.ready).toBe(false);

    const hold = barrier(2);
    const { sent, transport } = capture();
    const gated = async (req: ISendRequest): Promise<ISendResult> => {
      const payload = JSON.parse(req.body) as Record<string, unknown>;
      if (payload.type === "test.ping") await hold();
      return transport(req);
    };

    const [a, b] = await Promise.all([
      run(hosting, npo.id, { transport: gated }),
      run(hosting, npo.id, { transport: gated }),
    ]);

    expect(a.ready).toBe(true);
    expect(b.ready).toBe(true);
    const avail_sends = sent.filter(
      (s) => s.payload.type === "availability.changed"
    );
    expect(avail_sends).toHaveLength(1);
    const [ep] = await endpoints(npo.id);
    const [delivery] = await t.db
      .select()
      .from(partner_webhook_deliveries)
      .where(
        and(
          eq(partner_webhook_deliveries.endpoint_id, ep!.id),
          eq(
            partner_webhook_deliveries.event_id,
            String(avail_sends[0]!.payload.id)
          )
        )
      );
    expect(delivery).toMatchObject({
      event_type: "availability.changed",
      result: "delivered",
      attempts: 1,
    });
  });

  test("rolls back ready_at if queueing initial readiness fails and delivers cleanly on rerun", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const first = capture();
    const drop_tenant = async (req: ISendRequest): Promise<ISendResult> => {
      const payload = JSON.parse(req.body) as Record<string, unknown>;
      if (payload.type === "test.ping") {
        // triggers a failure inside queue_initial_readiness after send_test succeeds
        await t.db
          .delete(partner_tenants)
          .where(eq(partner_tenants.npo_id, npo.id));
      }
      return first.transport(req);
    };

    await expect(
      run(hosting, npo.id, { transport: drop_tenant })
    ).rejects.toThrow(/no partner tenant/);
    expect((await get_site(as_db(t.db), npo.id))?.ready_at).toBeNull();

    const retry = capture();
    const r = await run(hosting, npo.id, { transport: retry.transport });

    expect(r.ready).toBe(true);
    expect(r.site.ready_at).not.toBeNull();
    expect(retry.sent.map((s) => s.payload.type)).toEqual([
      "test.ping",
      "availability.changed",
    ]);
  });

  test("re-delivers availability.changed when a replacement tenant reuses the same webhook endpoint", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const first = capture();
    const initial = await run(hosting, npo.id, { transport: first.transport });
    expect(initial.ready).toBe(true);
    expect(first.sent.map((s) => s.payload.type)).toEqual([
      "test.ping",
      "availability.changed",
    ]);

    // hosting loses the tenant; refresh clears ready_at while keeping the endpoint and delivery row
    hosting.lose_tenant("hope-water");
    await refresh_site(as_db(t.db), hosting, npo.id);
    expect((await get_site(as_db(t.db), npo.id))?.ready_at).toBeNull();

    const second = capture();
    const replaced = await run(hosting, npo.id, {
      transport: second.transport,
    });

    expect(replaced.ready).toBe(true);
    expect(second.sent.map((s) => s.payload.type)).toEqual([
      "test.ping",
      "availability.changed",
    ]);
    expect(second.sent[1]!.payload.id).toBe(first.sent[1]!.payload.id);
  });

  test("does not queue or push availability.changed when the site moves away during test.ping", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const { sent, transport } = capture();
    const move_during_test = async (
      req: ISendRequest
    ): Promise<ISendResult> => {
      const payload = JSON.parse(req.body) as Record<string, unknown>;
      if (payload.type === "test.ping") {
        hosting.lose_tenant("hope-water");
        await refresh_site(as_db(t.db), hosting, npo.id);
      }
      return transport(req);
    };

    const r = await run(hosting, npo.id, { transport: move_during_test });

    expect(r.ready).toBe(false);
    expect(sent.map((s) => s.payload.type)).toEqual(["test.ping"]);
    const avail_rows = await t.db
      .select()
      .from(partner_webhook_deliveries)
      .where(eq(partner_webhook_deliveries.event_type, "availability.changed"));
    expect(avail_rows).toHaveLength(0);
  });

  function fake_pmd() {
    let seq = 0;
    const domains: Array<{
      id: string;
      domain_name: string;
      enabled: boolean;
      apple_pay: { status: string };
      google_pay: { status: string };
      link: { status: string };
    }> = [];
    const client = {
      list: vi.fn(async (p: { domain_name?: string }) => ({
        data: p.domain_name
          ? domains.filter((d) => d.domain_name === p.domain_name)
          : domains,
        has_more: false,
      })),
      create: vi.fn(async (p: { domain_name: string }) => {
        const d = {
          id: `pmd_${++seq}`,
          domain_name: p.domain_name,
          enabled: true,
          apple_pay: { status: "active" },
          google_pay: { status: "active" },
          link: { status: "active" },
        };
        domains.push(d);
        return d;
      }),
      update: vi.fn(async (id: string, p: { enabled?: boolean }) => {
        const d = domains.find((x) => x.id === id)!;
        Object.assign(d, p);
        return d;
      }),
    };
    return { client: client as unknown as IPmdClient, calls: client };
  }

  test("seeds the site's hostname into partner_wallet_hosts and registers it before initial readiness", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const { sent, transport } = capture();
    const pmd = fake_pmd();

    const r = await provision_site({
      db: as_db(t.db),
      hosting,
      npo_id: npo.id,
      by: null,
      send: { transport } as never,
      wallet_domains: pmd.client,
    });

    expect(r.ready).toBe(true);
    expect(pmd.calls.create).toHaveBeenCalledExactlyOnceWith({
      domain_name: "hope-water.better.giving",
    });
    expect(await list_wallet_hosts(as_db(t.db), npo.id)).toEqual([
      {
        host: "hope-water.better.giving",
        status: "registered",
        wallets: {
          apple_pay: { state: "active", detail: null },
          google_pay: { state: "active", detail: null },
          link: { state: "active", detail: null },
        },
      },
    ]);
    const avail = sent.find((s) => s.payload.type === "availability.changed")!;
    expect(avail.payload.data).toMatchObject({
      wallet_hosts: [
        {
          host: "hope-water.better.giving",
          status: "registered",
          wallets: { apple_pay: { state: "active", detail: null } },
        },
      ],
    });

    // re-running provision is idempotent and makes no second Stripe create
    await provision_site({
      db: as_db(t.db),
      hosting,
      npo_id: npo.id,
      by: null,
      send: { transport } as never,
      wallet_domains: pmd.client,
    });
    expect(pmd.calls.create).toHaveBeenCalledTimes(1);
  });

  test("transient Stripe registration failure does not block provisioning and leaves the host queued for the cron drain", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const { sent, transport } = capture();
    const pmd = fake_pmd();
    pmd.calls.create.mockRejectedValueOnce(
      new Error("stripe temporarily down")
    );

    const r = await provision_site({
      db: as_db(t.db),
      hosting,
      npo_id: npo.id,
      by: null,
      send: { transport } as never,
      wallet_domains: pmd.client,
    });

    expect(r.ready).toBe(true);
    expect(r.site.ready_at).not.toBeNull();
    expect(r.site.last_error).toBeNull();
    const avail = sent.find((s) => s.payload.type === "availability.changed")!;
    expect(avail.payload.data).toMatchObject({
      wallet_hosts: [
        {
          host: "hope-water.better.giving",
          status: "registered",
          wallets: {
            apple_pay: { state: "inactive", detail: "registering" },
          },
        },
      ],
    });

    // once backoff elapses, the cron drain completes registration
    await t.db
      .update(partner_wallet_hosts)
      .set({ next_attempt_at: sql`now() - interval '1 second'` })
      .where(eq(partner_wallet_hosts.host, "hope-water.better.giving"));
    await drain_wallet_writes(t.db as unknown as Db, pmd.client);
    expect(pmd.calls.create).toHaveBeenCalledTimes(2);
    expect(await list_wallet_hosts(as_db(t.db), npo.id)).toMatchObject([
      {
        host: "hope-water.better.giving",
        wallets: { apple_pay: { state: "active", detail: null } },
      },
    ]);
  });

  test("re-provisioning a ready site preserves existing embed hosts and backfills a missing hosted wallet host", async () => {
    const npo = await seed_site_npo("hope-water");
    const hosting = new FakeHosting();
    const r = await run(hosting, npo.id);
    expect(r.ready).toBe(true);

    // add an external embed host, then remove the hosted site's row to simulate a ready site missing its wallet host
    await put_wallet_hosts(as_db(t.db), npo.id, ["embed.example.org"]);
    await t.db
      .delete(partner_wallet_host_npos)
      .where(eq(partner_wallet_host_npos.host, "hope-water.better.giving"));
    await t.db
      .delete(partner_wallet_hosts)
      .where(eq(partner_wallet_hosts.host, "hope-water.better.giving"));

    const pmd = fake_pmd();
    const again = await provision_site({
      db: as_db(t.db),
      hosting,
      npo_id: npo.id,
      by: null,
      send: send_204 as never,
      wallet_domains: pmd.client,
    });

    expect(again.ready).toBe(true);
    expect(pmd.calls.create).toHaveBeenCalledExactlyOnceWith({
      domain_name: "hope-water.better.giving",
    });
    expect(
      (await list_wallet_hosts(as_db(t.db), npo.id)).map((x) => [
        x.host,
        x.status,
        x.wallets.apple_pay.state,
      ])
    ).toEqual([
      ["embed.example.org", "registered", "inactive"],
      ["hope-water.better.giving", "registered", "active"],
    ]);
  });
});

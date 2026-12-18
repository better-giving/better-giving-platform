import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import Stripe from "stripe";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import type { Db } from "../pg/db";
import type { TestDb } from "../pg/test-utils/pglite";
import type { IPmdClient } from "./wallet-hosts";

const report_error = vi.hoisted(() => vi.fn());
vi.mock("#/errors/report", () => ({ report_error }));

const { create_test_db } = await import("../pg/test-utils/pglite");
const { hosted_sites } = await import("../pg/schema/hosted-sites");
const { registrations } = await import("../pg/schema/registration");
const { partner_wallet_hosts, partner_wallet_host_npos } =
  await import("../pg/schema/partner");
const { rate_limit_windows } = await import("../pg/schema/rate-limit");
const { mint_key, event_host_set } = await import("./keys");
const wh = await import("./wallet-hosts");

const as_db = (x: unknown) => x as Db;

let test_db: TestDb;
const db = () => as_db(test_db.db);

beforeAll(async () => {
  test_db = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.client.close();
});

interface IDomain {
  id: string;
  domain_name: string;
  enabled: boolean;
  apple_pay: { status: string; status_details?: { error_message: string } };
  google_pay: { status: string };
  link: { status: string };
}

/** a Stripe account's payment method domains, behind the three calls the
 * registry makes */
function fake_stripe(
  initial: Array<Partial<IDomain> & { domain_name: string }> = []
) {
  let n = 0;
  const domains: IDomain[] = [];
  const add = (d: Partial<IDomain> & { domain_name: string }) => {
    const row: IDomain = {
      id: `pmd_${++n}`,
      enabled: true,
      apple_pay: { status: "active" },
      google_pay: { status: "active" },
      link: { status: "active" },
      ...d,
    };
    domains.push(row);
    return row;
  };
  for (const d of initial) add(d);
  const client = {
    list: vi.fn(
      async (p: {
        domain_name?: string;
        limit?: number;
        starting_after?: string;
      }) => {
        let rows = p.domain_name
          ? domains.filter((d) => d.domain_name === p.domain_name)
          : domains;
        if (p.starting_after) {
          const i = rows.findIndex((d) => d.id === p.starting_after);
          rows = rows.slice(i + 1);
        }
        const limit = p.limit ?? 10;
        return { data: rows.slice(0, limit), has_more: rows.length > limit };
      }
    ),
    create: vi.fn(async (p: { domain_name: string }) => add(p)),
    update: vi.fn(async (id: string, p: { enabled?: boolean }) => {
      const d = domains.find((x) => x.id === id)!;
      Object.assign(d, p);
      return d;
    }),
  };
  return { client: client as unknown as IPmdClient, calls: client, domains };
}

let regs = 0;
/** a nonprofit with a live key, its approved registration naming `website` */
async function seed_tenant(website: string | null = null) {
  regs += 1;
  const staff = (await seed_user(test_db.db, `staff-${regs}@test.com`))!;
  const npo = (await seed_npo(test_db.db, {
    registration_number: `EIN-W${regs}`,
  }))!;
  await mint_key(db(), { npo_id: npo.id, minted_by: staff.id });
  await test_db.db.insert(registrations).values({
    id: `reg-${regs}`,
    r_id: staff.id,
    o_website: website,
    status: "03",
    status_approved_npo_id: npo.id,
  } as typeof registrations.$inferInsert);
  return { npo_id: npo.id, staff_id: staff.id };
}

beforeEach(async () => {
  report_error.mockReset();
  await test_db.db.delete(hosted_sites);
  await test_db.db.delete(partner_wallet_host_npos);
  await test_db.db.delete(partner_wallet_hosts);
  await test_db.db.delete(rate_limit_windows);
});

describe("wallet host registry", () => {
  test("the registration's own website registers by itself, and a second put makes no second create", async () => {
    const t = await seed_tenant("https://www.Good-Cause.org/about");
    const stripe = fake_stripe();

    const first = await wh.put_wallet_hosts(db(), t.npo_id, [
      "www.good-cause.org",
    ]);
    expect(first).toEqual({
      ok: true,
      rows: [
        {
          host: "www.good-cause.org",
          status: "registered",
          wallets: {
            apple_pay: { state: "inactive", detail: "registering" },
            google_pay: { state: "inactive", detail: "registering" },
            link: { state: "inactive", detail: "registering" },
          },
        },
      ],
    });
    expect(stripe.calls.create).not.toHaveBeenCalled();

    await wh.drain_wallet_writes(db(), stripe.client);
    await wh.put_wallet_hosts(db(), t.npo_id, ["www.good-cause.org"]);
    await wh.drain_wallet_writes(db(), stripe.client);

    expect(stripe.calls.create).toHaveBeenCalledTimes(1);
    expect(stripe.calls.create).toHaveBeenCalledWith({
      domain_name: "www.good-cause.org",
    });
    expect(await wh.list_wallet_hosts(db(), t.npo_id)).toEqual([
      {
        host: "www.good-cause.org",
        status: "registered",
        wallets: {
          apple_pay: { state: "active", detail: null },
          google_pay: { state: "active", detail: null },
          link: { state: "active", detail: null },
        },
      },
    ]);
  });
  test("a host already on Stripe is found by its exact name and adopted, with no create", async () => {
    const t = await seed_tenant("good-cause.org");
    const stripe = fake_stripe([
      { domain_name: "other.good-cause.org" },
      { domain_name: "good-cause.org", google_pay: { status: "inactive" } },
    ]);

    await wh.put_wallet_hosts(db(), t.npo_id, ["good-cause.org"]);
    await wh.drain_wallet_writes(db(), stripe.client);

    expect(stripe.calls.list).toHaveBeenCalledWith({
      domain_name: "good-cause.org",
      limit: 1,
    });
    expect(stripe.calls.create).not.toHaveBeenCalled();
    const [row] = await test_db.db
      .select()
      .from(partner_wallet_hosts)
      .where(eq(partner_wallet_hosts.host, "good-cause.org"));
    expect(row).toMatchObject({
      stripe_domain_id: "pmd_2",
      created_by_registry: false,
    });
    const [listed] = await wh.list_wallet_hosts(db(), t.npo_id);
    expect(listed.wallets.google_pay).toEqual({
      state: "inactive",
      detail: null,
    });
  });

  test("a typed host the nonprofit isn't known to own waits for review, and registers once staff approve it", async () => {
    const t = await seed_tenant("good-cause.org");
    const stripe = fake_stripe();

    const put = await wh.put_wallet_hosts(db(), t.npo_id, [
      "https://Shop.Example.com:8443/donate?x=1",
    ]);
    expect(put.ok && put.rows).toEqual([
      {
        host: "shop.example.com",
        status: "waiting_review",
        wallets: {
          apple_pay: { state: "inactive", detail: "waiting for review" },
          google_pay: { state: "inactive", detail: "waiting for review" },
          link: { state: "inactive", detail: "waiting for review" },
        },
      },
    ]);
    await wh.drain_wallet_writes(db(), stripe.client);
    await wh.sweep_wallet_domains(db(), stripe.client);
    await wh.drain_wallet_writes(db(), stripe.client);
    expect(stripe.calls.create).not.toHaveBeenCalled();

    const reviewed = await wh.review_wallet_host(db(), {
      npo_id: t.npo_id,
      host: "shop.example.com",
      decision: "approve",
      reviewed_by: t.staff_id,
    });
    expect(reviewed?.status).toBe("registered");
    await wh.drain_wallet_writes(db(), stripe.client);
    expect(stripe.calls.create).toHaveBeenCalledExactlyOnceWith({
      domain_name: "shop.example.com",
    });
  });

  test("a review whose host can't be marked due records no decision", async () => {
    const t = await seed_tenant();
    await wh.put_wallet_hosts(db(), t.npo_id, ["shop.example.com"]);
    await test_db.db.execute(sql`
      create function no_due() returns trigger language plpgsql as
      $$ begin raise exception 'due write down'; end $$`);
    await test_db.db.execute(sql`
      create trigger no_due before update on partner_wallet_hosts
      for each row execute function no_due()`);
    try {
      await expect(
        wh.review_wallet_host(db(), {
          npo_id: t.npo_id,
          host: "shop.example.com",
          decision: "approve",
          reviewed_by: t.staff_id,
        })
      ).rejects.toThrow();
    } finally {
      await test_db.db.execute(
        sql`drop trigger no_due on partner_wallet_hosts`
      );
      await test_db.db.execute(sql`drop function no_due`);
    }

    const [row] = await test_db.db
      .select({ review: partner_wallet_host_npos.review })
      .from(partner_wallet_host_npos)
      .where(eq(partner_wallet_host_npos.npo_id, t.npo_id));
    expect(row!.review).toBe("waiting");
  });

  // pglite is one connection, so two transactions can't be held open against
  // each other: what keeps a save's upsert off a review is that both take the
  // tenant row's lock first, which the statements each sends show
  test("a review takes the tenant row's lock first, as a save does, so a save can't write over its decision", async () => {
    const t = await seed_tenant();
    await wh.put_wallet_hosts(db(), t.npo_id, ["shop.example.com"]);
    const sent: string[] = [];
    const logged = as_db(
      drizzle(test_db.client, {
        logger: { logQuery: (q) => void sent.push(q) },
      })
    );
    const first = () => sent.splice(0)[0];
    const tenant_lock = expect.stringMatching(
      /^select .* from "partner_tenants" where .* for update$/
    );

    await wh.put_wallet_hosts(logged, t.npo_id, ["shop.example.com"]);
    expect(first()).toEqual(tenant_lock);

    await wh.review_wallet_host(logged, {
      npo_id: t.npo_id,
      host: "shop.example.com",
      decision: "approve",
      reviewed_by: t.staff_id,
    });
    expect(first()).toEqual(tenant_lock);
  });

  test("a refused host stays refused while listed and is never registered", async () => {
    const t = await seed_tenant();
    const stripe = fake_stripe();
    await wh.put_wallet_hosts(db(), t.npo_id, ["shop.example.com"]);
    await wh.review_wallet_host(db(), {
      npo_id: t.npo_id,
      host: "shop.example.com",
      decision: "refuse",
      reviewed_by: t.staff_id,
    });
    const again = await wh.put_wallet_hosts(db(), t.npo_id, [
      "shop.example.com",
    ]);
    await wh.drain_wallet_writes(db(), stripe.client);
    expect(again.ok && again.rows.map((r) => r.status)).toEqual(["refused"]);
    expect(stripe.calls.create).not.toHaveBeenCalled();
  });

  test("a key's nonprofit reads only its own row of a host it shares, and the host registers once", async () => {
    const a = await seed_tenant("shared.example.org");
    const b = await seed_tenant();
    const stripe = fake_stripe();

    await wh.put_wallet_hosts(db(), a.npo_id, ["shared.example.org"]);
    await wh.put_wallet_hosts(db(), b.npo_id, [
      "shared.example.org",
      "b-only.example.org",
    ]);
    await wh.drain_wallet_writes(db(), stripe.client);

    const rows_a = await wh.list_wallet_hosts(db(), a.npo_id);
    const rows_b = await wh.list_wallet_hosts(db(), b.npo_id);
    expect(rows_a.map((r) => [r.host, r.status])).toEqual([
      ["shared.example.org", "registered"],
    ]);
    // b typed a host a owns: b's use of it still waits for review
    expect(rows_b.map((r) => [r.host, r.status])).toEqual([
      ["b-only.example.org", "waiting_review"],
      ["shared.example.org", "waiting_review"],
    ]);
    expect(JSON.stringify([rows_a, rows_b])).not.toContain("pmd_");
    expect(stripe.calls.create).toHaveBeenCalledTimes(1);

    await wh.review_wallet_host(db(), {
      npo_id: b.npo_id,
      host: "shared.example.org",
      decision: "approve",
      reviewed_by: b.staff_id,
    });
    await wh.drain_wallet_writes(db(), stripe.client);
    expect(stripe.calls.create).toHaveBeenCalledTimes(1);
  });

  test("a 429 holds the writer back for retry-after, the put still answers, and a later drain registers", async () => {
    const t = await seed_tenant("good-cause.org");
    const stripe = fake_stripe();
    stripe.calls.create.mockRejectedValueOnce(
      new Stripe.errors.StripeRateLimitError({
        message: "Too many requests",
        statusCode: 429,
        headers: { "retry-after": "120" },
      } as never)
    );

    const put = await wh.put_wallet_hosts(db(), t.npo_id, ["good-cause.org"]);
    expect(put.ok).toBe(true);
    await wh.drain_wallet_writes(db(), stripe.client);
    await wh.drain_wallet_writes(db(), stripe.client);
    expect(stripe.calls.create).toHaveBeenCalledTimes(1);

    const [held] = await test_db.db
      .select({
        wait_s: sql<number>`extract(epoch from ${partner_wallet_hosts.next_attempt_at} - now())::int`,
      })
      .from(partner_wallet_hosts);
    expect(held.wait_s).toBeGreaterThan(100);
    expect(held.wait_s).toBeLessThanOrEqual(120);
    expect(report_error).not.toHaveBeenCalled();

    // retry-after has passed
    await test_db.db
      .update(partner_wallet_hosts)
      .set({ next_attempt_at: sql`now() - interval '1 second'` });
    await wh.drain_wallet_writes(db(), stripe.client);
    expect(stripe.calls.create).toHaveBeenCalledTimes(2);
    const [row] = await wh.list_wallet_hosts(db(), t.npo_id);
    expect(row.wallets.apple_pay.state).toBe("active");
  });

  test("the sweep pages the whole Stripe list once, however many tenants there are, and runs once a day", async () => {
    const tenants = [
      await seed_tenant("one.example.org"),
      await seed_tenant("two.example.org"),
      await seed_tenant("three.example.org"),
    ];
    const hosts = ["one.example.org", "two.example.org", "three.example.org"];
    for (const [i, t] of tenants.entries()) {
      await wh.put_wallet_hosts(db(), t.npo_id, [hosts[i]]);
    }
    const stripe = fake_stripe(
      Array.from({ length: 230 }, (_, i) => ({
        domain_name: `d${i}.elsewhere.org`,
      }))
    );

    await wh.wallet_hosts_tick(db(), stripe.client);
    const pages = stripe.calls.list.mock.calls.filter(
      ([p]) => p.domain_name === undefined
    );
    expect(pages).toHaveLength(3);
    expect(pages.map(([p]) => p.starting_after)).toEqual([
      undefined,
      "pmd_100",
      "pmd_200",
    ]);

    stripe.calls.list.mockClear();
    await wh.wallet_hosts_tick(db(), stripe.client);
    expect(
      stripe.calls.list.mock.calls.filter(([p]) => p.domain_name === undefined)
    ).toHaveLength(0);
  });

  test("the sweep records a domain the registry didn't create as observed, and nothing ever disables one", async () => {
    const t = await seed_tenant("ours.example.org");
    const stripe = fake_stripe([
      { domain_name: "theirs.example.org" },
      { domain_name: "Adopted.Example.org" },
    ]);

    await wh.sweep_wallet_domains(db(), stripe.client);
    const observed = await test_db.db
      .select({
        host: partner_wallet_hosts.host,
        created_by_registry: partner_wallet_hosts.created_by_registry,
        enabled: partner_wallet_hosts.enabled,
      })
      .from(partner_wallet_hosts)
      .orderBy(partner_wallet_hosts.host);
    expect(observed).toEqual([
      {
        host: "adopted.example.org",
        created_by_registry: false,
        enabled: true,
      },
      { host: "theirs.example.org", created_by_registry: false, enabled: true },
    ]);

    // listed and dropped again: the adopted domain stays enabled, while the
    // one the registry created is disabled
    await wh.put_wallet_hosts(db(), t.npo_id, [
      "ours.example.org",
      "adopted.example.org",
    ]);
    await wh.review_wallet_host(db(), {
      npo_id: t.npo_id,
      host: "adopted.example.org",
      decision: "approve",
      reviewed_by: t.staff_id,
    });
    await wh.drain_wallet_writes(db(), stripe.client);
    expect(stripe.calls.create).toHaveBeenCalledExactlyOnceWith({
      domain_name: "ours.example.org",
    });

    await wh.put_wallet_hosts(db(), t.npo_id, []);
    await wh.drain_wallet_writes(db(), stripe.client);
    await wh.sweep_wallet_domains(db(), stripe.client);
    await wh.drain_wallet_writes(db(), stripe.client);

    const ours = stripe.domains.find(
      (d) => d.domain_name === "ours.example.org"
    )!;
    expect(stripe.calls.update.mock.calls).toEqual([
      [ours.id, { enabled: false }],
    ]);
    expect(
      stripe.domains.filter((d) => !d.enabled).map((d) => d.domain_name)
    ).toEqual(["ours.example.org"]);
  });

  test("a nonprofit may hold at most the cap of hosts waiting or registered; refused ones don't count", async () => {
    const t = await seed_tenant();
    const many = Array.from(
      { length: wh.MAX_WALLET_HOSTS_PER_NPO + 1 },
      (_, i) => `h${i}.example.org`
    );

    const over = await wh.put_wallet_hosts(db(), t.npo_id, many);
    expect(over).toEqual({
      ok: false,
      errors: [{ path: "hosts", message: expect.stringContaining("at most") }],
    });
    expect(await wh.list_wallet_hosts(db(), t.npo_id)).toEqual([]);

    await wh.put_wallet_hosts(db(), t.npo_id, ["h0.example.org"]);
    await wh.review_wallet_host(db(), {
      npo_id: t.npo_id,
      host: "h0.example.org",
      decision: "refuse",
      reviewed_by: t.staff_id,
    });
    const at_cap = await wh.put_wallet_hosts(db(), t.npo_id, many);
    expect(at_cap.ok && at_cap.rows).toHaveLength(many.length);
  });

  test("a host that isn't a public fqdn is refused by its index, and the tenant's own host is always kept", async () => {
    const t = await seed_tenant();
    await event_host_set(db(), t.npo_id, "site.example.org");

    const bad = await wh.put_wallet_hosts(db(), t.npo_id, [
      "ok.example.org",
      "127.0.0.1",
      "http://localhost:3000",
      "intranet",
      "[::1]",
    ]);
    expect(bad.ok === false && bad.errors.map((e) => e.path)).toEqual([
      "hosts.1",
      "hosts.2",
      "hosts.3",
      "hosts.4",
    ]);

    const put = await wh.put_wallet_hosts(db(), t.npo_id, []);
    expect(put.ok && put.rows.map((r) => [r.host, r.status])).toEqual([
      ["site.example.org", "registered"],
    ]);
  });

  test("a hosted site's own hostname is auto-owned and always kept by put_wallet_hosts even without event_host", async () => {
    const t = await seed_tenant();
    await test_db.db
      .insert(hosted_sites)
      .values({ npo_id: t.npo_id, label: "hope-water", state: "live" });

    const put = await wh.put_wallet_hosts(db(), t.npo_id, [
      "embed.example.org",
    ]);
    expect(put.ok && put.rows.map((r) => [r.host, r.status])).toEqual([
      ["embed.example.org", "waiting_review"],
      ["hope-water.better.giving", "registered"],
    ]);

    const cleared = await wh.put_wallet_hosts(db(), t.npo_id, []);
    expect(cleared.ok && cleared.rows.map((r) => [r.host, r.status])).toEqual([
      ["hope-water.better.giving", "registered"],
    ]);

    // a failed hosted_sites row (e.g. colliding label) is neither auto-owned nor forced
    const failed = await seed_tenant();
    await test_db.db
      .insert(hosted_sites)
      .values({ npo_id: failed.npo_id, label: "taken-site", state: "failed" });
    const put_failed = await wh.put_wallet_hosts(db(), failed.npo_id, [
      "taken-site.better.giving",
    ]);
    expect(
      put_failed.ok && put_failed.rows.map((r) => [r.host, r.status])
    ).toEqual([["taken-site.better.giving", "waiting_review"]]);
    const cleared_failed = await wh.put_wallet_hosts(db(), failed.npo_id, []);
    expect(cleared_failed.ok && cleared_failed.rows).toEqual([]);
  });

  test("ensure_wallet_host re-enables registry-disabled domains, skips externally disabled ones, and returns null without a partner tenant", async () => {
    const t = await seed_tenant();
    const stripe = fake_stripe([
      { domain_name: "external.better.giving", enabled: false },
    ]);

    // registry-created domain that was disabled is marked due and re-enabled
    await wh.ensure_wallet_host(db(), t.npo_id, "ours.better.giving");
    await wh.settle_wallet_host(db(), stripe.client, "ours.better.giving");
    await wh.put_wallet_hosts(db(), t.npo_id, []);
    await wh.drain_wallet_writes(db(), stripe.client);
    const [disabled_row] = await test_db.db
      .select()
      .from(partner_wallet_hosts)
      .where(eq(partner_wallet_hosts.host, "ours.better.giving"));
    expect(disabled_row).toMatchObject({
      created_by_registry: true,
      enabled: false,
      next_attempt_at: null,
    });

    await wh.ensure_wallet_host(db(), t.npo_id, "ours.better.giving");
    expect(
      await wh.settle_wallet_host(db(), stripe.client, "ours.better.giving")
    ).toBe(true);
    const [reenabled] = await test_db.db
      .select()
      .from(partner_wallet_hosts)
      .where(eq(partner_wallet_hosts.host, "ours.better.giving"));
    expect(reenabled.enabled).toBe(true);

    // externally disabled domain (created_by_registry: false) is not re-marked due
    await wh.sweep_wallet_domains(db(), stripe.client);
    await wh.ensure_wallet_host(db(), t.npo_id, "external.better.giving");
    const [ext_row] = await test_db.db
      .select()
      .from(partner_wallet_hosts)
      .where(eq(partner_wallet_hosts.host, "external.better.giving"));
    expect(ext_row).toMatchObject({
      created_by_registry: false,
      enabled: false,
      next_attempt_at: null,
    });

    // nonprofit with no partner_tenants row returns null cleanly
    const plain = (await seed_npo(test_db.db, {
      registration_number: "EIN-NO-TENANT",
    }))!;
    expect(
      await wh.ensure_wallet_host(db(), plain.id, "plain.better.giving")
    ).toBeNull();
  });

  test("sweep_wallet_domains does not wipe a domain settled mid-sweep, and ensure_wallet_host re-queues a claimed host", async () => {
    const t = await seed_tenant();
    const stripe = fake_stripe();
    await wh.ensure_wallet_host(db(), t.npo_id, "raced.better.giving");

    // simulate an inline settle landing while sweep's list pagination is in flight
    const original_list = stripe.calls.list.getMockImplementation()!;
    stripe.calls.list.mockImplementationOnce(async (p) => {
      const page = await original_list(p);
      await wh.settle_wallet_host(db(), stripe.client, "raced.better.giving");
      return page;
    });

    await wh.sweep_wallet_domains(db(), stripe.client);

    const [kept] = await test_db.db
      .select()
      .from(partner_wallet_hosts)
      .where(eq(partner_wallet_hosts.host, "raced.better.giving"));
    expect(kept).toMatchObject({
      stripe_domain_id: "pmd_1",
      created_by_registry: true,
      enabled: true,
    });

    // active claimed_until lease causes ensure_wallet_host to re-mark due
    await test_db.db
      .update(partner_wallet_hosts)
      .set({
        claimed_until: sql`now() + interval '5 minutes'`,
        next_attempt_at: null,
      })
      .where(eq(partner_wallet_hosts.host, "raced.better.giving"));
    await wh.ensure_wallet_host(db(), t.npo_id, "raced.better.giving");
    const [requeued] = await test_db.db
      .select()
      .from(partner_wallet_hosts)
      .where(eq(partner_wallet_hosts.host, "raced.better.giving"));
    expect(requeued.next_attempt_at).not.toBeNull();
  });

  test("sweep_wallet_domains does not overwrite a domain re-enabled inline or actively claimed mid-sweep", async () => {
    const t = await seed_tenant();
    const stripe = fake_stripe();

    // seed, register, then disable a registry-owned domain
    await wh.ensure_wallet_host(db(), t.npo_id, "re-enabled.better.giving");
    await wh.settle_wallet_host(
      db(),
      stripe.client,
      "re-enabled.better.giving"
    );
    await wh.put_wallet_hosts(db(), t.npo_id, []);
    await wh.drain_wallet_writes(db(), stripe.client);

    // mark due for re-enable, then simulate sweep fetching the disabled snapshot
    // before inline settle re-enables it and clears next_attempt_at
    await wh.ensure_wallet_host(db(), t.npo_id, "re-enabled.better.giving");
    const original_list = stripe.calls.list.getMockImplementation()!;
    stripe.calls.list.mockImplementationOnce(async (p) => {
      const page = await original_list(p);
      // clone page items before settle mutates the fake in place
      const stale = { ...page, data: page.data.map((d) => ({ ...d })) };
      expect(stale.data[0].enabled).toBe(false);
      await wh.settle_wallet_host(
        db(),
        stripe.client,
        "re-enabled.better.giving"
      );
      return stale;
    });

    await wh.sweep_wallet_domains(db(), stripe.client);

    const [row] = await test_db.db
      .select()
      .from(partner_wallet_hosts)
      .where(eq(partner_wallet_hosts.host, "re-enabled.better.giving"));
    expect(row).toMatchObject({
      enabled: true,
      next_attempt_at: null,
    });
    const [listed] = await wh.list_wallet_hosts(db(), t.npo_id);
    expect(listed.wallets.apple_pay.state).toBe("active");

    // an actively claimed row is also skipped by sweep page upserts
    await test_db.db
      .update(partner_wallet_hosts)
      .set({
        claimed_until: sql`now() + interval '5 minutes'`,
        checked_at: sql`now() - interval '1 hour'`,
      })
      .where(eq(partner_wallet_hosts.host, "re-enabled.better.giving"));
    stripe.domains[0].enabled = false;
    await wh.sweep_wallet_domains(db(), stripe.client);
    const [claimed_row] = await test_db.db
      .select()
      .from(partner_wallet_hosts)
      .where(eq(partner_wallet_hosts.host, "re-enabled.better.giving"));
    expect(claimed_row.enabled).toBe(true);
  });

  test("ensure_wallet_host seeds idempotently without disturbing existing hosts, upgrades waiting/refused, and preserves backoff", async () => {
    const t = await seed_tenant();
    const stripe = fake_stripe();

    // existing embed host must stay untouched when the hosted site host is seeded
    await wh.put_wallet_hosts(db(), t.npo_id, ["embed.example.org"]);

    const seeded = await wh.ensure_wallet_host(
      db(),
      t.npo_id,
      "Hope-Water.Better.Giving"
    );
    expect(seeded).toBe("hope-water.better.giving");
    expect(
      (await wh.list_wallet_hosts(db(), t.npo_id)).map((r) => [
        r.host,
        r.status,
      ])
    ).toEqual([
      ["embed.example.org", "waiting_review"],
      ["hope-water.better.giving", "registered"],
    ]);

    // settle_wallet_host registers only that host and marks it active
    expect(
      await wh.settle_wallet_host(
        db(),
        stripe.client,
        "hope-water.better.giving"
      )
    ).toBe(true);
    expect(stripe.calls.create).toHaveBeenCalledExactlyOnceWith({
      domain_name: "hope-water.better.giving",
    });

    // calling ensure_wallet_host again on an active domain leaves next_attempt_at null
    await wh.ensure_wallet_host(db(), t.npo_id, "hope-water.better.giving");
    const [active_row] = await test_db.db
      .select()
      .from(partner_wallet_hosts)
      .where(eq(partner_wallet_hosts.host, "hope-water.better.giving"));
    expect(active_row.next_attempt_at).toBeNull();
    expect(
      await wh.settle_wallet_host(
        db(),
        stripe.client,
        "hope-water.better.giving"
      )
    ).toBe(false);
    expect(stripe.calls.create).toHaveBeenCalledTimes(1);

    // previously refused host is upgraded to auto, and a future backoff is preserved
    const second = await seed_tenant();
    await wh.put_wallet_hosts(db(), second.npo_id, ["second.better.giving"]);
    await wh.review_wallet_host(db(), {
      npo_id: second.npo_id,
      host: "second.better.giving",
      decision: "refuse",
      reviewed_by: second.staff_id,
    });
    await test_db.db
      .update(partner_wallet_hosts)
      .set({ next_attempt_at: sql`now() + interval '10 minutes'` })
      .where(eq(partner_wallet_hosts.host, "second.better.giving"));

    await wh.ensure_wallet_host(db(), second.npo_id, "second.better.giving");
    expect(
      (await wh.list_wallet_hosts(db(), second.npo_id)).map((r) => [
        r.host,
        r.status,
      ])
    ).toEqual([["second.better.giving", "registered"]]);
    const [held] = await test_db.db
      .select({
        wait_s: sql<number>`extract(epoch from ${partner_wallet_hosts.next_attempt_at} - now())::int`,
      })
      .from(partner_wallet_hosts)
      .where(eq(partner_wallet_hosts.host, "second.better.giving"));
    expect(held.wait_s).toBeGreaterThan(500);
  });
});

import { inArray, sql } from "drizzle-orm";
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
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const report_error = vi.hoisted(() => vi.fn());

vi.mock("$/pg/db", () => ({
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
vi.mock("#/errors/report", () => ({ report_error }));
/** the account's payment method domains, behind the calls the registry makes */
const pmd = vi.hoisted(() => {
  let n = 0;
  const domains: Array<{ id: string; domain_name: string; enabled: boolean }> =
    [];
  const wallet = { status: "active" };
  return {
    domains,
    list: vi.fn(async (p: { domain_name?: string }) => ({
      data: domains.filter((d) => d.domain_name === p.domain_name),
      has_more: false,
    })),
    create: vi.fn(async (p: { domain_name: string }) => {
      const d = {
        id: `pmd_${++n}`,
        enabled: true,
        apple_pay: wallet,
        google_pay: wallet,
        link: wallet,
        ...p,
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
});
vi.mock("$/kit/stripe", () => ({ stripe: { paymentMethodDomains: pmd } }));
/** an error `register_wallet_hosts` throws in place of running, when set */
const register_fault = vi.hoisted(() => ({ current: null as Error | null }));
vi.mock("$/partner/wallet-hosts", async (load_real) => {
  const real = await load_real<typeof import("$/partner/wallet-hosts")>();
  return {
    ...real,
    register_wallet_hosts: (
      ...args: Parameters<typeof real.register_wallet_hosts>
    ) =>
      register_fault.current
        ? Promise.reject(register_fault.current)
        : real.register_wallet_hosts(...args),
  };
});

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { partner_wallet_hosts } = await import("$/pg/schema/partner");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { mint_key } = await import("$/partner/keys");
const { loader, action } = await import("./api.partner.v1.wallet-hosts");

type Db = Parameters<typeof mint_key>[0];
const as_db = (x: unknown) => x as Db;
const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  report_error.mockReset();
  register_fault.current = null;
  pmd.domains.length = 0;
  pmd.list.mockClear();
  pmd.create.mockClear();
  pmd.update.mockClear();
  await db().delete(rate_limit_windows);
  await db().delete(partner_wallet_hosts);
  await db().delete(npos);
  await db().delete(user);
});

const URL_ = "https://app.test/api/partner/v1/wallet-hosts";

const seed_two = async () => {
  const staff = (await seed_user(db(), "ada@test.com"))!;
  const mine = (await seed_npo(db(), { registration_number: "EIN-MINE" }))!;
  const theirs = (await seed_npo(db(), { registration_number: "EIN-THEM" }))!;
  const key = await mint_key(as_db(db()), {
    npo_id: mine.id,
    minted_by: staff.id,
  });
  const their_key = await mint_key(as_db(db()), {
    npo_id: theirs.id,
    minted_by: staff.id,
  });
  return { key: key.key, their_key: their_key.key };
};

const call = (
  handler: typeof loader,
  method: string,
  token: string | null,
  body?: unknown
) =>
  handler({
    request: new Request(URL_, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params: {},
    context: {},
  } as never);

/** pins the options the route sends with each Stripe call it makes inline */
const INLINE = { timeout: 5_000, maxNetworkRetries: 1 };
const registering = { state: "inactive", detail: "registering" };

/** each host, and whether the database clock holds it back past now */
const due_later = async (hosts: string[]) =>
  (
    await db()
      .select({
        host: partner_wallet_hosts.host,
        later: sql<boolean>`${partner_wallet_hosts.next_attempt_at} > now()`,
      })
      .from(partner_wallet_hosts)
      .where(inArray(partner_wallet_hosts.host, hosts))
      .orderBy(partner_wallet_hosts.host)
  ).map((r) => [r.host, r.later]);

const put = (token: string | null, body: unknown) =>
  call(action, "PUT", token, body);
const get = (token: string | null) => call(loader, "GET", token);

describe("/api/partner/v1/wallet-hosts", () => {
  test("a put answers the tenant's rows uncached, and a get by another key never sees them", async () => {
    const { key, their_key } = await seed_two();

    const res = await put(key, { hosts: ["Shop.Example.org"] });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const rows = [
      {
        host: "shop.example.org",
        status: "registered",
        wallets: {
          apple_pay: { state: "active", detail: null },
          google_pay: { state: "active", detail: null },
          link: { state: "active", detail: null },
        },
      },
    ];
    expect(await res.json()).toEqual({ hosts: rows });

    expect(await (await get(key)).json()).toEqual({ hosts: rows });
    await put(their_key, { hosts: ["shop.example.org"] });
    expect(await (await put(their_key, { hosts: [] })).json()).toEqual({
      hosts: [],
    });
    expect(await (await get(key)).json()).toEqual({ hosts: rows });
  });

  test("a put registers the hosts it adds, switches off the ones it drops and turns a re-listed one back on, all before it answers", async () => {
    const { key } = await seed_two();

    const added = await (
      await put(key, { hosts: ["shop.example.org"] })
    ).json();
    expect(pmd.list).toHaveBeenCalledExactlyOnceWith(
      { domain_name: "shop.example.org", limit: 1 },
      INLINE
    );
    expect(pmd.create).toHaveBeenCalledExactlyOnceWith(
      { domain_name: "shop.example.org" },
      INLINE
    );
    expect(added.hosts[0].wallets.apple_pay).toEqual({
      state: "active",
      detail: null,
    });

    const [domain] = pmd.domains;
    expect(await (await put(key, { hosts: [] })).json()).toEqual({
      hosts: [],
    });
    expect(pmd.update).toHaveBeenCalledExactlyOnceWith(
      domain.id,
      { enabled: false },
      INLINE
    );

    const back = await (await put(key, { hosts: ["shop.example.org"] })).json();
    expect(pmd.update).toHaveBeenLastCalledWith(
      domain.id,
      { enabled: true },
      INLINE
    );
    expect(pmd.create).toHaveBeenCalledTimes(1);
    expect(back.hosts[0].wallets.link).toEqual({
      state: "active",
      detail: null,
    });
  });

  test("a 429 ends the run without a report: the put answers 200 and every due host is held for the retry-after", async () => {
    const { key } = await seed_two();
    pmd.create.mockRejectedValueOnce(
      new Stripe.errors.StripeRateLimitError({
        message: "Too many requests",
        statusCode: 429,
        headers: { "retry-after": "120" },
      } as never)
    );

    const res = await put(key, {
      hosts: ["one.example.org", "two.example.org"],
    });
    expect(res.status).toBe(200);
    expect(pmd.create).toHaveBeenCalledTimes(1);
    expect(
      (await res.json()).hosts.map(
        (h: { wallets: { apple_pay: unknown } }) => h.wallets.apple_pay
      )
    ).toEqual([registering, registering]);
    expect(report_error).not.toHaveBeenCalled();
    expect(await due_later(["one.example.org", "two.example.org"])).toEqual([
      ["one.example.org", true],
      ["two.example.org", true],
    ]);
  });

  test("a failure ends the run before the dropped hosts: the put answers 200, reports it, and backs the host off", async () => {
    const { key } = await seed_two();
    await put(key, { hosts: ["old.example.org"] });
    pmd.create.mockRejectedValueOnce(new Error("stripe is down"));

    // due is [new.example.org, next.example.org, old.example.org]: listed
    // hosts first, so the failure on the first leaves the drop undone
    const res = await put(key, {
      hosts: ["new.example.org", "next.example.org"],
    });
    expect(res.status).toBe(200);
    expect(pmd.create).toHaveBeenCalledTimes(2);
    expect(pmd.update).not.toHaveBeenCalled();
    expect(
      (await res.json()).hosts.map(
        (h: { wallets: { link: unknown } }) => h.wallets.link
      )
    ).toEqual([registering, registering]);
    expect(report_error).toHaveBeenCalledExactlyOnceWith(
      expect.any(Error),
      expect.objectContaining({ where: "partner-wallet-host" })
    );
    expect(await due_later(["new.example.org", "next.example.org"])).toEqual([
      ["new.example.org", true],
      ["next.example.org", false],
    ]);
  });

  test("an error thrown while registering is reported, and the put still answers 200 with its committed rows", async () => {
    const { key } = await seed_two();
    register_fault.current = new Error("connection reset");

    const res = await put(key, { hosts: ["shop.example.org"] });
    expect(res.status).toBe(200);
    expect((await res.json()).hosts[0].wallets.google_pay).toEqual(registering);
    expect(report_error).toHaveBeenCalledExactlyOnceWith(
      register_fault.current,
      expect.objectContaining({ where: "partner-wallet-hosts-put" })
    );
    expect(pmd.create).not.toHaveBeenCalled();
    expect((await (await get(key)).json()).hosts).toHaveLength(1);
  });

  test("a host that isn't a public fqdn, or a body that isn't a host list, is a 400 invalid_request", async () => {
    const { key } = await seed_two();

    const res = await put(key, { hosts: ["ok.example.org", "192.168.0.1"] });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "invalid_request",
      errors: [{ path: "hosts.1" }],
    });
    const shapeless = await put(key, { hosts: "ok.example.org" });
    expect([shapeless.status, (await shapeless.json()).code]).toEqual([
      400,
      "invalid_request",
    ]);
    expect(await (await get(key)).json()).toEqual({ hosts: [] });
  });

  test("no key is a 401, and a post is not_found", async () => {
    await seed_two();
    expect((await get(null)).status).toBe(401);
    expect((await put(null, { hosts: [] })).status).toBe(401);
    const post = await call(action, "POST", null, { hosts: [] });
    expect([post.status, (await post.json()).code]).toEqual([404, "not_found"]);
  });
});

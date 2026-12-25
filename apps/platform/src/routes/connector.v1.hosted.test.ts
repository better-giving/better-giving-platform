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
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { reset_rate_limits } from "$/auth/rate-limit";
import { FakeHosting } from "$/hosting/fake";
import { provision_site } from "$/hosting/provision";
import { user } from "$/pg/schema/auth";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import {
  partner_keys,
  partner_tenants,
  partner_webhook_endpoints,
} from "$/pg/schema/partner";
import { user_npo_memberships } from "$/pg/schema/user";
import { create_test_db, type TestDb } from "$/pg/test-utils/pglite";

const held = vi.hoisted(() => ({
  db: null as unknown,
  npo_id: 0,
  refuse: false,
  limited: false,
}));
vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    { get: (_, key) => (held.db as Record<PropertyKey, unknown>)[key] }
  ),
}));
// no spread of the real module: loading it pulls `http` in through `reads`,
// which would then bind the real key check instead of this one
vi.mock("$/connector/gate", () => ({
  reserve_ip: () => ({}),
  require_live_key: async () =>
    held.refuse
      ? new Response("{}", { status: 401 })
      : { id: "k1", npo_id: held.npo_id, allowed_by: "u1" },
  reserve_keyed: () => (held.limited ? null : {}),
}));
vi.mock("@/errors/report", () => ({ report_error: vi.fn() }));

const hello = await import("./connector.v1.hello");
const splat = await import("./connector.v1.$");
const memberships = await import("./connector.v1.memberships");
const { CONNECTOR_ACTIONS, HOSTED_SITE_ACTIONS } =
  await import("$/connector/actions");

let t: TestDb;
const fetch_mock = vi.fn();

beforeAll(async () => {
  t = await create_test_db();
  held.db = t.db;
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  reset_rate_limits();
  held.refuse = false;
  held.limited = false;
  await t.db.delete(hosted_sites);
  await t.db.delete(partner_webhook_endpoints);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(user_npo_memberships);
  await t.db.delete(npos);
  await t.db.delete(user);
  fetch_mock.mockReset();
  fetch_mock.mockResolvedValue(Response.json({ ok: true }, { status: 200 }));
  vi.stubGlobal("fetch", fetch_mock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

let n = 0;
const seed = async (hosted: boolean) => {
  const npo = (await seed_npo(t.db, {
    slug: `hope-${++n}`,
    name: "Hope Water",
    registration_number: `EIN-RT${n}`,
  }))!;
  held.npo_id = npo.id;
  if (!hosted) return npo;
  const u = (await seed_user(t.db, `admin-${n}@hope.test`))!;
  await t.db
    .insert(user_npo_memberships)
    .values({ user_id: u.id, npo_id: npo.id });
  await provision_site({
    db: t.db as never,
    hosting: new FakeHosting(),
    npo_id: npo.id,
    by: null,
    send: {
      transport: async () => ({ status: 204, reason: null, excerpt: "" }),
    } as never,
  });
  return npo;
};

const call = (method: string, path: string) =>
  (method === "GET" ? splat.loader : splat.action)({
    request: new Request(`https://bg.test${path}`, {
      method,
      body: method === "GET" ? undefined : "{}",
      headers: { authorization: "Bearer cnk_platform_key" },
    }),
    params: {},
    context: {},
  } as never) as Promise<Response>;

describe("hello", () => {
  test("lists Platform's actions beside the ones only a hosted site serves", async () => {
    const res = (await hello.loader({
      request: new Request("https://bg.test/connector/v1/hello"),
      params: {},
      context: {},
    } as never)) as Response;

    const { actions } = await res.json();
    expect(actions).toEqual([...CONNECTOR_ACTIONS, ...HOSTED_SITE_ACTIONS]);
    expect(actions).toContain("update_campaign_content");
    expect(actions).toContain("update_campaign_blocks");
  });
});

describe("an action Platform does not serve", () => {
  test("goes to a hosted nonprofit's site", async () => {
    await seed(true);

    const res = await call("PATCH", "/connector/v1/campaigns/c1/content");

    expect(res.status).toBe(200);
    expect(fetch_mock.mock.calls[0][0]).toBe(
      "https://hope-1.better.giving/connector/v1/campaigns/c1/content"
    );
    expect(fetch_mock.mock.calls[0][1].method).toBe("PATCH");
  });

  test("a gift recorded through Platform's donations route reaches the site", async () => {
    await seed(true);

    const donations = await import("./connector.v1.donations");
    const res = (await donations.action({
      request: new Request("https://bg.test/connector/v1/donations", {
        method: "POST",
        body: "{}",
        headers: { authorization: "Bearer cnk_platform_key" },
      }),
      params: {},
      context: {},
    } as never)) as Response;

    expect(res.status).toBe(200);
    expect(fetch_mock.mock.calls[0][0]).toBe(
      "https://hope-2.better.giving/connector/v1/donations"
    );
    expect(fetch_mock.mock.calls[0][1].method).toBe("POST");
  });

  test("nothing is sent before the key check or past the rate limit", async () => {
    await seed(true);

    held.limited = true;
    const limited = await call("PATCH", "/connector/v1/campaigns/c1/content");
    expect(limited.status).toBe(429);

    held.limited = false;
    held.refuse = true;
    const refused = await call("PATCH", "/connector/v1/campaigns/c1/content");
    // a refused key on a hosted action is told to reconnect, not that it is unknown
    expect(refused.status).toBe(401);
    expect(fetch_mock).not.toHaveBeenCalled();
  });

  test("a hosted nonprofit's memberships are Platform's own answer and reach no site", async () => {
    await seed(true);
    fetch_mock.mockClear();

    const res = (await memberships.loader({
      request: new Request("https://bg.test/connector/v1/memberships", {
        headers: { authorization: "Bearer cnk_platform_key" },
      }),
      url: new URL("https://bg.test/connector/v1/memberships"),
      params: {},
      context: {},
    } as never)) as Response;

    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body).toHaveProperty("data");
    expect(fetch_mock).not.toHaveBeenCalled();
  });

  test("tells a classic nonprofit which actions its pages use", async () => {
    await seed(false);

    const res = await call("POST", "/connector/v1/donation-page/reset");

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.code).toBe("invalid");
    expect(body.detail).toContain("update_campaign_blocks");
    expect(fetch_mock).not.toHaveBeenCalled();
  });

  // the connector tells a classic nonprofit from a hosted one by this answer
  test("a classic nonprofit's content catalog is invalid and reaches no site", async () => {
    await seed(false);

    const res = await call("GET", "/connector/v1/content/catalog");

    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("invalid");
    expect(fetch_mock).not.toHaveBeenCalled();
  });

  test("a read of an action Platform does not serve reaches the site's own answer", async () => {
    await seed(true);
    fetch_mock.mockResolvedValueOnce(
      Response.json({ code: "unknown_action" }, { status: 404 })
    );

    const res = await call("GET", "/connector/v1/content/catalog");

    expect(res.status).toBe(404);
    expect(fetch_mock.mock.calls[0][1].method).toBe("GET");
  });

  test("a classic nonprofit's other unknown path is still unknown_action", async () => {
    await seed(false);

    const res = await call("GET", "/connector/v1/no-such");

    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("unknown_action");
  });
});

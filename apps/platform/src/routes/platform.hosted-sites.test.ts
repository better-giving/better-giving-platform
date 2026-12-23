import path from "node:path";
import type { RouteConfigEntry } from "@react-router/dev/routes";
import { eq } from "drizzle-orm";
import {
  createStaticHandler,
  type RouteObject,
  RouterContextProvider,
} from "react-router";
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
import { seed_site_key } from "#/__tests__/fixtures/hosted-site";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import type { FakeHosting } from "$/hosting/fake";
import { stored_client } from "$/hosting/platform-client";
import { seal, unseal } from "$/partner/keys";
import type { TestDb } from "$/pg/test-utils/pglite";

// the staff action under its real parent, as in platform.partner-keys.test.ts:
// the route config fs-routes builds, the platform layout's own middleware, and
// react-router's static handler
const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const session = vi.hoisted(() => ({
  user: null as { id: string; role: string } | null,
}));
const fake = vi.hoisted(() => ({ current: null as FakeHosting | null }));
// the signed test a provision sends to the site: the one outbound call the
// route cannot be given a transport for
const site_answer = vi.hoisted(() => ({
  status: 204 as number | null,
  sent: [] as string[],
}));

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
vi.mock("#/.server/auth/auth", () => ({
  auth: {
    api: {
      getSession: vi.fn(async () =>
        session.user ? { user: session.user } : null
      ),
    },
  },
}));
const pmd = vi.hoisted(() => ({
  list: vi.fn(async () => ({ data: [], has_more: false })),
  create: vi.fn(async (p: { domain_name: string }) => ({
    id: `pmd_${p.domain_name}`,
    domain_name: p.domain_name,
    enabled: true,
    apple_pay: { status: "active" },
    google_pay: { status: "active" },
    link: { status: "active" },
  })),
  update: vi.fn(async () => ({})),
}));
vi.mock("$/kit/stripe", () => ({
  stripe: { paymentMethodDomains: pmd },
}));
vi.mock("@/errors/report", () => ({ report_error: vi.fn() }));
vi.mock("$/partner/webhook-send", async (orig) => ({
  ...(await orig<typeof import("$/partner/webhook-send")>()),
  post_signed: async (url: string) => {
    site_answer.sent.push(url);
    return { status: site_answer.status, reason: null, excerpt: "" };
  },
}));
vi.mock("$/hosting/client", async (orig) => ({
  ...(await orig<typeof import("$/hosting/client")>()),
  hosting_client: () => fake.current,
}));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const {
  partner_keys,
  partner_tenants,
  partner_wallet_host_npos,
  partner_wallet_hosts,
  partner_webhook_endpoints,
} = await import("$/pg/schema/partner");
const { user_npo_memberships } = await import("$/pg/schema/user");
const { FakeHosting: Fake } = await import("$/hosting/fake");
const { HostingError } = await import("$/hosting/client");

const app_dir = path.resolve(import.meta.dirname, "..");
Object.assign(globalThis, { __reactRouterAppDirectory: app_dir });
const { default: config } = await import("#/routes");

const ROUTE_FILE = "routes/platform.hosted-sites.ts";

const find_parent = (
  entries: RouteConfigEntry[],
  file: string
): RouteConfigEntry | undefined => {
  for (const e of entries) {
    if (e.children?.some((c) => c.file === file)) return e;
    const deeper = find_parent(e.children ?? [], file);
    if (deeper) return deeper;
  }
};

const parent = find_parent(await config, ROUTE_FILE);
const child = parent?.children?.find((c) => c.file === ROUTE_FILE);
const parent_mod = await import(
  /* @vite-ignore */ path.join(app_dir, parent!.file)
);
const child_mod = await import(
  /* @vite-ignore */ path.join(app_dir, ROUTE_FILE)
);

const handler = createStaticHandler([
  {
    id: parent!.id,
    path: parent!.path,
    middleware: parent_mod.middleware,
    children: [
      {
        id: child!.id,
        path: child!.path,
        loader: child_mod.loader,
        action: child_mod.action,
      },
    ],
  } as RouteObject,
]);

const URL_ = "https://bg.test/platform/hosted-sites";
const SAME_ORIGIN_JSON = {
  "content-type": "application/json",
  "sec-fetch-site": "same-origin",
};

const hit = async (method: string, body?: unknown): Promise<Response> => {
  const request = new Request(URL_, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: SAME_ORIGIN_JSON,
  });
  const res = await handler.queryRoute(request, {
    requestContext: new RouterContextProvider(),
    generateMiddlewareResponse: (query) => query(request),
  });
  if (!(res instanceof Response)) throw new Error("no response");
  return res;
};

const post_raw = async (
  raw: string,
  headers: Record<string, string> = SAME_ORIGIN_JSON
): Promise<Response> => {
  const request = new Request(URL_, { method: "POST", body: raw, headers });
  const res = await handler.queryRoute(request, {
    requestContext: new RouterContextProvider(),
    generateMiddlewareResponse: (query) => query(request),
  });
  if (!(res instanceof Response)) throw new Error("no response");
  return res;
};

const STAFF = { id: "", role: "admin" };

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  const { db } = test_db.current!;
  await db.delete(partner_wallet_host_npos);
  await db.delete(partner_wallet_hosts);
  await db.delete(hosted_sites);
  await db.delete(user_npo_memberships);
  await db.delete(partner_keys);
  await db.delete(partner_tenants);
  await db.delete(npos);
  await db.delete(user);
  STAFF.id = (await seed_user(db, "staff@bg.test"))!.id;
  session.user = STAFF;
  fake.current = new Fake();
  site_answer.status = 204;
  site_answer.sent = [];
  pmd.list.mockClear();
  pmd.create.mockClear();
  pmd.update.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const seed_site = async (
  state: "live" | "creating" = "live",
  ready = false
) => {
  const { db } = test_db.current!;
  const npo = (await seed_npo(db, {
    slug: "hope-water",
    registration_number: "EIN-HSR",
  }))!;
  await db.insert(hosted_sites).values({
    npo_id: npo.id,
    label: "hope-water",
    state,
    ready_at: ready ? new Date().toISOString() : null,
    ...(ready && { partner_key_id: await seed_site_key(db, npo.id) }),
    // a live site holds its connector key and Platform's client at its
    // sign-in; one without either is repaired
    connector_key_sealed: seal("site-connector-key"),
    ...stored_client({ client_id: "bgp_seed", client_secret: "bgcs_seed" }),
  });
  return npo;
};

const seed_member_npo = async () => {
  const { db } = test_db.current!;
  const npo = (await seed_npo(db, {
    slug: "hope-water",
    registration_number: "EIN-HSR",
  }))!;
  const member = (await seed_user(db, "admin@hope.test"))!;
  await db
    .insert(user_npo_memberships)
    .values({ user_id: member.id, npo_id: npo.id });
  return npo;
};

const OPS = [
  { op: "provision", npo_id: 1 },
  { op: "refresh", npo_id: 1 },
  { op: "refresh_all" },
  { op: "stop_release", release_id: "rel-1" },
];

describe("route placement", () => {
  test("nests under the platform layout, whose middleware is auth then admin", async () => {
    expect(parent!.file).toBe("routes/platform/route.tsx");
    const { auth_mdlwr, admin_mdlwr } = await import("#/.server/auth");
    expect(parent_mod.middleware).toEqual([auth_mdlwr, admin_mdlwr]);
  });
});

describe("access", () => {
  test.each(OPS)("a signed-in non-admin is refused 403 on $op", async (op) => {
    await seed_site();
    session.user = { id: STAFF.id, role: "user" };

    const res = await hit("POST", op);

    expect(res.status).toBe(403);
    expect(fake.current!.calls).toHaveLength(0);
  });

  test.each(OPS)("no session is sent to sign in on $op", async (op) => {
    session.user = null;
    const res = await hit("POST", op);
    expect(res.status).toBe(302);
    expect(fake.current!.calls).toHaveLength(0);
  });

  test("a non-admin cannot read the list either", async () => {
    await seed_site();
    session.user = { id: STAFF.id, role: "user" };
    expect((await hit("GET")).status).toBe(403);
  });
});

describe("list", () => {
  test("shows each site's state, version, migration, release id and refresh time", async () => {
    const npo = await seed_site("creating");
    await test_db.current!.db.update(hosted_sites).set({
      version: "2.0.0",
      migration: "0004_z",
      release_id: "rel-2",
    });

    const res = await hit("GET");

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.json()).sites).toEqual([
      {
        npo_id: npo.id,
        label: "hope-water",
        state: "creating",
        version: "2.0.0",
        migration: "0004_z",
        release_id: "rel-2",
        last_error: null,
        ready: false,
        refreshed_at: null,
      },
    ]);
  });
});

describe("ops", () => {
  test("rejects a body that is not an op", async () => {
    expect((await hit("POST", { op: "nope" })).status).toBe(400);
  });

  test("provision answers a live ready site with no hosting call", async () => {
    const npo = await seed_site("live", true);

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: "live", ready: true });
    expect(fake.current!.calls).toHaveLength(0);
  });

  test("a live ready site without a legacy partner key lists as ready", async () => {
    const npo = await seed_site("live", true);
    const { db } = test_db.current!;
    await db
      .update(hosted_sites)
      .set({ partner_key_id: null })
      .where(eq(hosted_sites.npo_id, npo.id));

    const listed = await (await hit("GET")).json();

    expect(listed.sites).toMatchObject([{ npo_id: npo.id, ready: true }]);
  });

  test("provision on a live site that lost its platform client sends a new attempt and answers ready", async () => {
    const npo = await seed_member_npo();
    const { db } = test_db.current!;
    await hit("POST", { op: "provision", npo_id: npo.id });
    const [row] = await db.select().from(hosted_sites);
    await db
      .update(hosted_sites)
      .set({ platform_client_id: null, platform_client_secret_sealed: null })
      .where(eq(hosted_sites.npo_id, npo.id));
    fake.current!.calls.length = 0;

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: "live", ready: true });
    expect(fake.current!.calls.map((c) => c.op)).toContain("put_tenant");
    const [after] = await db.select().from(hosted_sites);
    expect(after!.platform_client_id).not.toBe(row!.platform_client_id);
  });

  test("provision on a live site that lost its connector key sends a new attempt and stores a key", async () => {
    const npo = await seed_member_npo();
    const { db } = test_db.current!;
    await hit("POST", { op: "provision", npo_id: npo.id });
    await db
      .update(hosted_sites)
      .set({ connector_key_sealed: null })
      .where(eq(hosted_sites.npo_id, npo.id));
    const puts = fake.current!.count("put_tenant");

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(200);
    expect(fake.current!.count("put_tenant")).toBe(puts + 1);
    const [row] = await db
      .select()
      .from(hosted_sites)
      .where(eq(hosted_sites.npo_id, npo.id));
    expect(row.connector_key_sealed).not.toBeNull();
    expect(unseal(row.connector_key_sealed!)).toBe(
      fake.current!.stored_connector_keys.get("hope-water")
    );
  });

  test("provision for a nonprofit with no member is 409", async () => {
    const npo = (await seed_npo(test_db.current!.db, {
      slug: "lonely",
      registration_number: "EIN-LON",
    }))!;
    const res = await hit("POST", { op: "provision", npo_id: npo.id });
    expect(res.status).toBe(409);
    expect(fake.current!.calls).toHaveLength(0);
  });

  test.each(OPS)(
    "with hosting off $op is 503 and creates nothing",
    async (op) => {
      const npo = await seed_site("creating");
      fake.current = null;

      const res = await hit("POST", {
        ...op,
        ...(op.npo_id ? { npo_id: npo.id } : {}),
      });

      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({
        error: expect.stringContaining("hosting is off"),
      });
      expect(
        await test_db.current!.db.select().from(partner_keys)
      ).toHaveLength(0);
    }
  );

  test("refresh writes hosting's version and migration", async () => {
    const npo = await seed_site("creating");
    fake.current!.tenants.set("hope-water", {
      label: "hope-water",
      host: "hope-water.better.giving",
      npo_id: npo.id,
      state: "live",
      version: "4.2.0",
      migration: "0011_q",
      release_id: null,
      error: null,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    });

    const res = await hit("POST", { op: "refresh", npo_id: npo.id });

    expect(await res.json()).toMatchObject({
      state: "live",
      version: "4.2.0",
      migration: "0011_q",
    });
  });

  test("stop_release stops it, and a repeat answers the same", async () => {
    fake.current!.releases.set("rel-1", {
      id: "rel-1",
      version: "2.0.0",
      state: "running",
      total: 3,
      done: 1,
      failed: 0,
      started_at: null,
      stopped_at: null,
    });
    const first = await (
      await hit("POST", { op: "stop_release", release_id: "rel-1" })
    ).json();
    const again = await (
      await hit("POST", { op: "stop_release", release_id: "rel-1" })
    ).json();
    expect(first.state).toBe("stopped");
    expect(again).toEqual(first);
    expect(
      (await hit("POST", { op: "stop_release", release_id: "nope" })).status
    ).toBe(404);
  });
});

describe("hosting fails", () => {
  const down = () =>
    new HostingError({
      status: null,
      retryable: true,
      code: "unreachable",
      message: "hosting could not be reached",
    });

  // hosting may have acted on a create that errored retryably, so the row stays
  // creating for the next provision to pick up
  test("provision with hosting unreachable on create is 503, retryable, and the site stays creating with the error kept", async () => {
    const npo = await seed_member_npo();
    fake.current!.fail_next_on("put_tenant", down);

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      error: "hosting could not be reached",
      retryable: true,
      site: { npo_id: npo.id, state: "creating" },
    });
    const [row] = await test_db.current!.db.select().from(hosted_sites);
    expect(row).toMatchObject({
      state: "creating",
      last_error: "hosting could not be reached",
    });
  });

  // 400/422 is the nonprofit's data refused; 401/403/404 is hosting failing us
  test.each([
    [422, 422],
    [400, 422],
    [401, 502],
    [403, 502],
    [404, 502],
  ])(
    "provision that hosting refuses for good with %i is %i, not retryable, and the site is recorded failed",
    async (from_hosting, answered) => {
      const npo = await seed_member_npo();
      fake.current!.fail_next_on(
        "put_tenant",
        () =>
          new HostingError({
            status: from_hosting,
            retryable: false,
            code: `http_${from_hosting}`,
            message: "hosting refused the tenant",
          })
      );

      const res = await hit("POST", { op: "provision", npo_id: npo.id });

      expect(res.status).toBe(answered);
      expect(await res.json()).toMatchObject({
        error: "hosting refused the tenant",
        retryable: false,
        site: { state: "failed", last_error: "hosting refused the tenant" },
      });
    }
  );

  test("provision whose tenant call fails with retryable error is 503, with the site still creating", async () => {
    const npo = await seed_member_npo();
    fake.current!.fail_next_on("put_tenant", down);

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      retryable: true,
      site: {
        state: "creating",
        ready: false,
        last_error: "hosting could not be reached",
      },
    });
  });

  const tenant = (o: {
    npo_id: number;
    state: "live" | "creating" | "failed";
  }) => ({
    label: "hope-water",
    host: "hope-water.better.giving",
    npo_id: o.npo_id,
    state: o.state,
    version: null,
    migration: null,
    release_id: null,
    error:
      o.state === "failed"
        ? { code: "migrate_failed", message: "the first migration failed" }
        : null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  // no hosting call threw, but the run ended with nothing made: a caller
  // keying on res.ok must not read these as success
  test("provision whose label hosting holds for another nonprofit is 409, with the site recorded failed", async () => {
    const npo = await seed_member_npo();
    fake.current!.tenants.set(
      "hope-water",
      tenant({ npo_id: npo.id + 1, state: "live" })
    );

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({
      error: "label_taken: hosting holds that label for another nonprofit",
      site: { npo_id: npo.id, state: "failed", ready: false },
    });
    expect(body).not.toHaveProperty("retryable");
  });

  // the label taken between get_tenant and put_tenant: hosting's own 409
  test("provision whose label hosting refuses at the create as taken is 409 too, not retryable, with the site recorded failed", async () => {
    const npo = await seed_member_npo();
    fake.current!.tenants.set(
      "hope-water",
      tenant({ npo_id: npo.id + 1, state: "live" })
    );
    fake.current!.hide_from_get = true;

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(fake.current!.count("put_tenant")).toBe(1);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "that label belongs to another nonprofit",
      retryable: false,
      site: { npo_id: npo.id, state: "failed", ready: false },
    });
  });

  test("provision of a tenant hosting reports failed is 409, carrying hosting's error", async () => {
    const npo = await seed_member_npo();
    fake.current!.create_state = "failed";
    fake.current!.create_error = {
      code: "migrate_failed",
      message: "the first migration failed",
    };

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "migrate_failed: the first migration failed",
      site: {
        state: "failed",
        last_error: "migrate_failed: the first migration failed",
      },
    });
  });

  test("provision of a tenant hosting reports failed with no error is 409 with a message, never a null error", async () => {
    const npo = await seed_member_npo();
    fake.current!.create_state = "failed";
    fake.current!.create_error = null;

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "hosting reports the site failed",
      site: { state: "failed", last_error: null },
    });
  });

  test.each(["creating", "failed"] as const)(
    "provision resumes a pre-existing %s tenant for the same nonprofit to 200 live",
    async (state) => {
      const npo = await seed_member_npo();
      fake.current!.tenants.set(
        "hope-water",
        tenant({ npo_id: npo.id, state })
      );

      const res = await hit("POST", { op: "provision", npo_id: npo.id });

      expect(res.status).toBe(200);
      expect(fake.current!.count("put_tenant")).toBe(1);
      expect(await res.json()).toMatchObject({
        npo_id: npo.id,
        state: "live",
        ready: true,
        last_error: null,
      });
    }
  );

  test("refresh with hosting unreachable is 503 and retryable", async () => {
    const npo = await seed_site("creating");
    fake.current!.fail_next_on("get_tenant", down);

    const res = await hit("POST", { op: "refresh", npo_id: npo.id });

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      error: "hosting could not be reached",
      retryable: true,
    });
  });
});

describe("provision succeeds", () => {
  test("a new site is 200, live and ready once its test delivery is answered 204, with the staff user on the webhook endpoint", async () => {
    const npo = await seed_member_npo();

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      npo_id: npo.id,
      label: "hope-water",
      state: "live",
      version: "1.0.0",
      migration: "0001_init",
      release_id: null,
      last_error: null,
      ready: true,
      refreshed_at: expect.any(String),
    });
    // test.ping, then initial availability.changed
    expect(site_answer.sent).toEqual([
      "https://hope-water.better.giving/api/sponsor/events",
      "https://hope-water.better.giving/api/sponsor/events",
    ]);
    const [ep] = await test_db
      .current!.db.select()
      .from(partner_webhook_endpoints);
    expect(ep.created_by).toBe(STAFF.id);
    expect(await test_db.current!.db.select().from(partner_keys)).toHaveLength(
      0
    );
    expect(pmd.create).toHaveBeenCalledExactlyOnceWith({
      domain_name: "hope-water.better.giving",
    });
  });

  test("a signed test not answered 204 is still 200, ready false, with the reason kept", async () => {
    const npo = await seed_member_npo();
    site_answer.status = 500;

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      state: "live",
      ready: false,
      last_error: "event endpoint test was not answered 204 (500)",
    });
  });

  test("a nonprofit that does not exist is 404", async () => {
    const res = await hit("POST", { op: "provision", npo_id: 987654 });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "nonprofit 987654 not found" });
    expect(fake.current!.calls).toHaveLength(0);
  });
});

describe("request shape", () => {
  const BAD_BODIES: Array<[string, unknown]> = [
    ["an unknown op", { op: "nope" }],
    ["no op", {}],
    ["null", null],
    ["an array", []],
    ["provision without npo_id", { op: "provision" }],
    ["npo_id 0", { op: "provision", npo_id: 0 }],
    ["a negative npo_id", { op: "refresh", npo_id: -3 }],
    ["a fractional npo_id", { op: "provision", npo_id: 1.5 }],
    ["a string npo_id", { op: "provision", npo_id: "1" }],
    ["an empty release_id", { op: "stop_release", release_id: "" }],
    [
      "a 201-character release_id",
      { op: "stop_release", release_id: "r".repeat(201) },
    ],
    ["a numeric release_id", { op: "stop_release", release_id: 5 }],
  ];

  test.each(BAD_BODIES)(
    "%s is 400 with no hosting call and no site made",
    async (_name, body) => {
      await seed_member_npo();
      await test_db.current!.db.delete(hosted_sites);

      const res = await hit("POST", body);

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: expect.any(String) });
      expect(fake.current!.calls).toHaveLength(0);
      expect(
        await test_db.current!.db.select().from(hosted_sites)
      ).toHaveLength(0);
    }
  );

  test("a body that is not JSON is 400 with no hosting call", async () => {
    const res = await post_raw("{not json");

    expect(res.status).toBe(400);
    expect(fake.current!.calls).toHaveLength(0);
  });

  // the two types a page on another origin can post with no preflight
  test.each([
    ["text/plain;charset=UTF-8", JSON.stringify({ op: "refresh_all" })],
    ["application/x-www-form-urlencoded", "op=refresh_all"],
  ])("a %s POST is 415 with no hosting call", async (type, raw) => {
    const res = await post_raw(raw, {
      "content-type": type,
      "sec-fetch-site": "same-origin",
    });

    expect(res.status).toBe(415);
    expect(fake.current!.calls).toHaveLength(0);
  });

  // a tenant page at <label>.better.giving is same-site, so its Lax session
  // cookie rides along; only the origin tells it apart
  test.each([
    ["Sec-Fetch-Site same-site", { "sec-fetch-site": "same-site" }],
    ["Sec-Fetch-Site cross-site", { "sec-fetch-site": "cross-site" }],
    [
      "no Sec-Fetch-Site and a tenant Origin",
      { origin: "https://hope-water.bg.test" },
    ],
    ["no Sec-Fetch-Site and no Origin", {}],
  ])("a JSON POST with %s is 403 with no hosting call", async (_, h) => {
    const res = await post_raw(JSON.stringify({ op: "refresh_all" }), {
      "content-type": "application/json",
      ...h,
    });

    expect(res.status).toBe(403);
    expect(fake.current!.calls).toHaveLength(0);
  });

  test("a JSON POST with no Sec-Fetch-Site and this origin is let through", async () => {
    const res = await post_raw(JSON.stringify({ op: "refresh_all" }), {
      "content-type": "application/json",
      origin: "https://bg.test",
    });

    expect(res.status).toBe(200);
    expect(fake.current!.count("list_tenants")).toBe(1);
  });

  test("a 200-character release_id is past validation", async () => {
    const res = await hit("POST", {
      op: "stop_release",
      release_id: "r".repeat(200),
    });

    expect(res.status).toBe(404);
    expect(fake.current!.count("stop_release")).toBe(1);
  });

  test.each(["PUT", "PATCH", "DELETE"])(
    "%s is 405 naming GET and POST, with no hosting call",
    async (method) => {
      const res = await hit(method, { op: "refresh_all" });

      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, POST");
      expect(fake.current!.calls).toHaveLength(0);
    }
  );
});

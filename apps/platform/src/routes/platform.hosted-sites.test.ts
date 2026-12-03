import path from "node:path";
import type { RouteConfigEntry } from "@react-router/dev/routes";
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
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import type { FakeHosting } from "$/hosting/fake";
import type { TestDb } from "$/pg/test-utils/pglite";

// the staff action under its real parent, as in platform.partner-keys.test.ts:
// the route config fs-routes builds, the platform layout's own middleware, and
// react-router's static handler
const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const session = vi.hoisted(() => ({
  user: null as { id: string; role: string } | null,
}));
const fake = vi.hoisted(() => ({ current: null as FakeHosting | null }));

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
vi.mock("#/errors/report", () => ({ report_error: vi.fn() }));
vi.mock("$/hosting/client", async (orig) => ({
  ...(await orig<typeof import("$/hosting/client")>()),
  hosting_client: () => fake.current,
}));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { partner_keys, partner_tenants } = await import("$/pg/schema/partner");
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

const hit = async (method: string, body?: unknown): Promise<Response> => {
  const request = new Request(URL_, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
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
  await db.delete(hosted_sites);
  await db.delete(user_npo_memberships);
  await db.delete(partner_keys);
  await db.delete(partner_tenants);
  await db.delete(npos);
  await db.delete(user);
  STAFF.id = (await seed_user(db, "staff@bg.test"))!.id;
  session.user = STAFF;
  fake.current = new Fake();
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
  });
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

  test("provision for a nonprofit with no member is 409", async () => {
    const npo = (await seed_npo(test_db.current!.db, {
      slug: "lonely",
      registration_number: "EIN-LON",
    }))!;
    const res = await hit("POST", { op: "provision", npo_id: npo.id });
    expect(res.status).toBe(409);
    expect(fake.current!.calls).toHaveLength(0);
  });

  test("with hosting off every op is 503 and creates nothing", async () => {
    const npo = await seed_site("creating");
    fake.current = null;
    for (const op of [
      { op: "provision", npo_id: npo.id },
      { op: "refresh", npo_id: npo.id },
      { op: "refresh_all" },
      { op: "stop_release", release_id: "rel-1" },
    ]) {
      expect((await hit("POST", op)).status).toBe(503);
    }
    expect(await test_db.current!.db.select().from(partner_keys)).toHaveLength(
      0
    );
  });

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
  const refused = () =>
    new HostingError({
      status: 422,
      retryable: false,
      code: "invalid",
      message: "hosting refused the tenant",
    });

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

  test("provision with hosting unreachable is 503, retryable, and the site is recorded failed", async () => {
    const npo = await seed_member_npo();
    fake.current!.fail_next_on("get_tenant", down);

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      error: "hosting could not be reached",
      retryable: true,
      site: { npo_id: npo.id, state: "failed" },
    });
    const [row] = await test_db.current!.db.select().from(hosted_sites);
    expect(row).toMatchObject({
      state: "failed",
      last_error: "hosting could not be reached",
    });
  });

  test("provision that hosting refuses for good is 502, not retryable, and the site is recorded failed", async () => {
    const npo = await seed_member_npo();
    fake.current!.fail_next_on("put_tenant", refused);

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({
      error: "hosting refused the tenant",
      retryable: false,
      site: { state: "failed", last_error: "hosting refused the tenant" },
    });
  });

  test("provision whose event registration hosting fails is 503, with the site as hosting reported it", async () => {
    const npo = await seed_member_npo();
    fake.current!.fail_next_on("put_events", down);

    const res = await hit("POST", { op: "provision", npo_id: npo.id });

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      retryable: true,
      site: {
        state: "live",
        ready: false,
        last_error: "hosting could not be reached",
      },
    });
  });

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

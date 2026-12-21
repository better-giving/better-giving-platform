import { fileURLToPath } from "node:url";
import { RouterContextProvider } from "react-router";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const get_session = vi.hoisted(() => vi.fn());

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

// the layout's real middleware runs; only the session it reads is faked
vi.mock("#/.server/auth/auth", () => ({
  auth: { api: { getSession: get_session } },
}));
vi.mock("#/.server/auth", async () => ({
  ...(await import("#/.server/auth/middleware")),
  account_of: vi.fn(),
}));

import { admin_ctx } from "#/.server/auth";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { user } from "$/pg/schema/auth";
import { npos } from "$/pg/schema/npo";
import { user_npo_memberships } from "$/pg/schema/user";
import { create_test_db } from "$/pg/test-utils/pglite";
import { middleware } from "./route";

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  get_session.mockReset();
  await db().delete(user_npo_memberships);
  await db().delete(npos);
  await db().delete(user);
});

/**
 * an in-app navigation to the dashboard, through the layout's middleware in
 * order; resolves to the nonprofit id the pages below would read, or rejects
 * with the layout's refusal. the raw request carries the router's `.data`
 * suffix and `_routes` query, while `url` is the page address
 */
async function open(id: string, who: { id: string; role: string } | null) {
  get_session.mockResolvedValue(who ? { user: who } : null);
  const url = new URL(`http://x/admin/${id}/dashboard`);
  const request = new Request(
    `http://x/admin/${id}/dashboard.data?_routes=routes%2Fadmin.%24id.dashboard`
  );
  const context = new RouterContextProvider();
  const args = {
    request,
    url,
    pattern: "/admin/:id/dashboard",
    params: { id },
    context,
  };
  let reached: number | undefined;
  const run = async (i: number): Promise<undefined> => {
    if (i === middleware.length) {
      reached = context.get(admin_ctx);
      return;
    }
    await middleware[i](args, () => run(i + 1));
  };
  await run(0);
  return reached;
}

type Entry = { id?: string; path?: string; children?: Entry[] };

/** every route under /admin/:id in the real route tree, with its parents' ids */
async function admin_pages() {
  // flatRoutes reads the app directory from this global, which the
  // react-router vite plugin sets in a real run
  (
    globalThis as { __reactRouterAppDirectory?: string }
  ).__reactRouterAppDirectory = fileURLToPath(
    new URL("../..", import.meta.url)
  );
  const config: Entry[] = await (await import("../../routes")).default;
  const pages: { id: string; parents: string[] }[] = [];
  const walk = (entries: Entry[], base: string, parents: string[]) => {
    for (const e of entries) {
      const full = [base, e.path].filter(Boolean).join("/");
      if (e.id && /^admin\/:id(\/|$)/.test(full)) {
        pages.push({ id: e.id, parents });
      }
      if (e.children)
        walk(e.children, full, e.id ? [...parents, e.id] : parents);
    }
  };
  walk(config, "", []);
  return pages;
}

async function setup() {
  const npo = await seed_npo(db(), { registration_number: "EIN-ACCESS" });
  const other = await seed_npo(db(), { registration_number: "EIN-ELSE" });
  const member = await seed_user(db(), "member@test.com");
  const rival = await seed_user(db(), "rival@test.com");
  const outsider = await seed_user(db(), "out@test.com");
  const staff = await seed_user(db(), "staff@test.com");
  await db()
    .insert(user_npo_memberships)
    .values([
      { user_id: member.id, npo_id: npo.id },
      { user_id: rival.id, npo_id: other.id },
    ]);
  return { npo, member, rival, outsider, staff };
}

describe("nonprofit admin layout access", () => {
  test("a visitor without a session is sent to sign up, back to the page", async () => {
    const { npo } = await setup();

    const refused = await open(String(npo.id), null).catch((e) => e);

    expect(refused).toBeInstanceOf(Response);
    expect(refused.status).toBe(302);
    const to = new URL(refused.headers.get("location"));
    expect(to.pathname).toBe("/signup");
    expect(to.searchParams.get("redirect")).toBe(`/admin/${npo.id}/dashboard`);
  });

  test.each([
    ["a signed-in user with no membership", "outsider"],
    ["a member of another nonprofit", "rival"],
  ] as const)("%s gets 403", async (_, who) => {
    const seeded = await setup();

    await expect(
      open(String(seeded.npo.id), { id: seeded[who].id, role: "user" })
    ).rejects.toMatchObject({ status: 403 });
  });

  test.each([
    ["a member", "member", "user"],
    ["Better Giving staff", "staff", "admin"],
  ] as const)(
    "%s gets in, with the nonprofit's id for the pages below",
    async (_, who, role) => {
      const seeded = await setup();

      expect(
        await open(String(seeded.npo.id), { id: seeded[who].id, role })
      ).toBe(seeded.npo.id);
    }
  );

  test.each([["abc"], ["0"]])(
    "id %s is a 400, not a membership lookup",
    async (id) => {
      const { member } = await setup();

      await expect(
        open(id, { id: member.id, role: "user" })
      ).rejects.toMatchObject({ status: 400 });
    }
  );

  test("every page under /admin/:id sits inside this layout, so none skips the check", async () => {
    const pages = await admin_pages();

    expect(pages.length).toBeGreaterThan(1);
    const outside = pages
      .filter((p) => p.id !== "routes/admin.$id")
      .filter((p) => !p.parents.includes("routes/admin.$id"))
      .map((p) => p.id);
    expect(outside).toEqual([]);
  });
});

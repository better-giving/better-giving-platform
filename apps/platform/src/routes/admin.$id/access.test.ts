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
 * a request for a page under the admin layout (dashboard, grants, payouts and
 * the rest inherit this middleware), run as the router runs it; resolves to
 * the nonprofit id the pages below would read, or rejects with the layout's
 * refusal
 */
async function open(id: string, who: { id: string; role: string } | null) {
  get_session.mockResolvedValue(who ? { user: who } : null);
  const url = new URL(`http://x/admin/${id}/dashboard`);
  const context = new RouterContextProvider();
  const args = { request: new Request(url), url, params: { id }, context };
  let reached: number | undefined;
  const run = async (i: number): Promise<undefined> => {
    if (i === middleware.length) {
      reached = context.get(admin_ctx);
      return;
    }
    await (middleware[i] as any)(args, () => run(i + 1));
  };
  await run(0);
  return reached;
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

  test("a signed-in user who is not a member of this nonprofit gets 403, even as a member of another", async () => {
    const { npo, outsider, rival } = await setup();

    await expect(
      open(String(npo.id), { id: outsider.id, role: "user" })
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      open(String(npo.id), { id: rival.id, role: "user" })
    ).rejects.toMatchObject({ status: 403 });
  });

  test("a member and Better Giving staff get in, with the nonprofit's id for the pages below", async () => {
    const { npo, member, staff } = await setup();

    expect(await open(String(npo.id), { id: member.id, role: "user" })).toBe(
      npo.id
    );
    expect(await open(String(npo.id), { id: staff.id, role: "admin" })).toBe(
      npo.id
    );
  });

  test("an id that is not a nonprofit id is a 400, not a membership lookup", async () => {
    const { member } = await setup();

    await expect(
      open("abc", { id: member.id, role: "user" })
    ).rejects.toMatchObject({ status: 400 });
  });
});

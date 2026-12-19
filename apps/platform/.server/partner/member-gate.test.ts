import { eq, like } from "drizzle-orm";
import type { RouterContextProvider } from "react-router";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo } from "#/__tests__/fixtures/funds";
import {
  MEMBER,
  seed_hosted_member,
  site_get,
} from "#/__tests__/fixtures/partner-dashboard";
import type { TestDb } from "../pg/test-utils/pglite";

const t = vi.hoisted(() => ({ current: null as TestDb | null }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("$/pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
vi.mock("#/errors/report", () => ({ report_error }));

const { create_test_db } = await import("../pg/test-utils/pglite");
const { hosted_sites } = await import("../pg/schema/hosted-sites");
const { partner_members } = await import("../pg/schema/partner");
const { rate_limit_windows } = await import("../pg/schema/rate-limit");
const { mint_key } = await import("./keys");
const { MEMBER_HEADER, open_member } = await import("./member-gate");

type Db = Parameters<typeof open_member>[0];
const as_db = (x: unknown) => x as Db;
const db = () => t.current!.db;

let n = 0;
const npo = async () =>
  (await seed_npo(db(), {
    registration_number: `gate-${++n}`,
    name: `Gate ${n}`,
  }))!.id;
const key_for = (npo_id: number) =>
  mint_key(db() as never, { npo_id, minted_by: null });

const open = (args: unknown) => {
  const { request, context } = args as {
    request: Request;
    context: RouterContextProvider;
  };
  return open_member(as_db(db()), request, "read", context);
};
const bearer = (token: string, member: string | null = MEMBER) =>
  new Request("https://app.test/api/partner/v1/dashboard", {
    headers: {
      authorization: `Bearer ${token}`,
      ...(member === null ? {} : { [MEMBER_HEADER]: member }),
    },
  });

const problem_of = async (r: unknown) => {
  expect(r).toBeInstanceOf(Response);
  const res = r as Response;
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  t.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.current?.client.close();
});
beforeEach(async () => {
  report_error.mockReset();
  await db().delete(rate_limit_windows);
});

describe("open_member", () => {
  test("the site's binding with a listed money member opens, the header trimmed and lower-cased", async () => {
    const id = await npo();
    await seed_hosted_member(db(), id);

    const m = await open(site_get(id, "/dashboard"));

    expect(m).toEqual({
      key: { id: `binding:${id}`, npo_id: id },
      npo_id: id,
      member: { email: "pat@example.org", money: true },
    });
  });

  test("the bearer key the site row names opens", async () => {
    const id = await npo();
    const key = await key_for(id);
    await seed_hosted_member(db(), id, { partner_key_id: key.id });

    const m = await open_member(as_db(db()), bearer(key.key), "read");

    expect(m).toMatchObject({ npo_id: id, key: { id: key.id } });
  });

  test("another key of the nonprofit, or a key of an unhosted one, is 401", async () => {
    const id = await npo();
    const site_key = await key_for(id);
    const other_key = await key_for(id);
    await seed_hosted_member(db(), id, { partner_key_id: site_key.id });
    const unhosted = await key_for(await npo());

    for (const k of [other_key, unhosted]) {
      const r = await problem_of(
        await open_member(as_db(db()), bearer(k.key), "read")
      );
      expect(r.status).toBe(401);
      expect(r.body.code).toBe("key_invalid");
    }
  });

  test("a failed site is 401", async () => {
    const id = await npo();
    await seed_hosted_member(db(), id);
    await db()
      .update(hosted_sites)
      .set({ state: "failed" })
      .where(eq(hosted_sites.npo_id, id));

    const r = await problem_of(await open(site_get(id, "/dashboard")));
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("key_invalid");
  });

  test.each([
    ["missing", null],
    ["not an email", "pat at example"],
    ["blank", "   "],
  ])(
    "a %s member header is 400 naming the header, never its value",
    async (_, member) => {
      const id = await npo();
      await seed_hosted_member(db(), id);

      const r = await problem_of(
        await open(site_get(id, "/dashboard", { member }))
      );

      expect(r.status).toBe(400);
      expect(r.body.code).toBe("invalid_request");
      expect(r.body.errors).toEqual([
        { path: MEMBER_HEADER, message: expect.any(String) },
      ]);
      if (member) expect(JSON.stringify(r.body)).not.toContain(member);
    }
  );

  test("a member off the list, without money access, or with no list sent is 403", async () => {
    const listed_without_money = await npo();
    await seed_hosted_member(db(), listed_without_money, {
      members: [{ email: "pat@example.org", money: false }],
    });
    const not_listed = await npo();
    await seed_hosted_member(db(), not_listed, {
      members: [{ email: "sam@example.org", money: true }],
    });
    const no_list = await npo();
    await seed_hosted_member(db(), no_list, { members: null });

    for (const id of [listed_without_money, not_listed, no_list]) {
      const r = await problem_of(await open(site_get(id, "/dashboard")));
      expect(r.status).toBe(403);
      expect(r.body.code).toBe("member_forbidden");
      expect(JSON.stringify(r.body).toLowerCase()).not.toContain("pat@");
    }
    expect(
      await db()
        .select()
        .from(partner_members)
        .where(eq(partner_members.npo_id, no_list))
    ).toEqual([]);
  });

  test("every call charges the key's read bucket, a refused member too", async () => {
    const id = await npo();
    await seed_hosted_member(db(), id, { members: [] });

    await open(site_get(id, "/dashboard"));
    await open(site_get(id, "/dashboard"));

    const [w] = await db()
      .select()
      .from(rate_limit_windows)
      .where(like(rate_limit_windows.key, `%read%binding:${id}`));
    expect(w?.count).toBe(2);
  });
});

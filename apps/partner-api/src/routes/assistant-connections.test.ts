import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { ConnectorAppId } from "@/connector-apps";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import type { TestDb } from "$/pg/test-utils/pglite";

const t = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
vi.mock("@/errors/report", () => ({ report_error: vi.fn() }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { connector_keys } = await import("$/pg/schema/connector");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { user_npo_memberships } = await import("$/pg/schema/user");
const { exchange_code, find_live_key, issue_code } =
  await import("$/connector/keys");
const { mint_key } = await import("$/partner/keys");
const { partner_api } = await import("../app");

const db = () => t.current!.db;

beforeAll(async () => {
  t.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.current?.client.close();
});

let n = 0;
/** a nonprofit with a live hosted site */
const seed = async () => {
  n += 1;
  const { id } = (await seed_npo(db(), {
    registration_number: `assistant-${n}`,
    name: `Assistant ${n}`,
  }))!;
  await db()
    .insert(hosted_sites)
    .values({ npo_id: id, label: `site-${id}`, state: "live" });
  return id;
};

/** a member of the nonprofit presses Allow and the assistant trades its code */
const connect = async (
  npo_id: number,
  first: string,
  last: string,
  app: ConnectorAppId | null = null
) => {
  const person = (await seed_user(
    db(),
    `${first}-${npo_id}@test.com`.toLowerCase(),
    first,
    last
  ))!;
  await db()
    .insert(user_npo_memberships)
    .values({ user_id: person.id, npo_id });
  const { code } = await issue_code(db() as never, {
    npo_id,
    allowed_by: person.id,
    iss: "https://connector.test",
    app,
  });
  const got = await exchange_code(db() as never, code);
  if (!got.ok) throw new Error("exchange refused");
  return got;
};

const call = (
  method: string,
  path: string,
  o: { npo_id?: number; token?: string } = {}
) =>
  partner_api.fetch(
    new Request(
      `https://app.test/api/partner/v1/assistant-connections${path}`,
      {
        method,
        headers: o.token ? { authorization: `Bearer ${o.token}` } : {},
      }
    ),
    { npo_id: o.npo_id }
  );
const list = async (npo_id: number) => {
  const res = await call("GET", "", { npo_id });
  expect(res.status).toBe(200);
  return (await res.json()).connections as Record<string, unknown>[];
};
const problem_of = async (res: Response) => ({
  status: res.status,
  code: (await res.json()).code,
});
const is_live = async (key: string) =>
  (await find_live_key(db() as never, key)) !== null;

describe("GET /assistant-connections", () => {
  test("a site reads its own nonprofit's connections, without the key, its hash, an email or a user id", async () => {
    const npo_id = await seed();
    const mine = await connect(npo_id, "Ada", "Lovelace", "claude");
    const used_at = "2026-12-01T08:00:00.000Z";
    await find_live_key(db() as never, mine.key, new Date(used_at));
    await connect(await seed(), "Bo", "Other");

    const res = await call("GET", "", { npo_id });

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      connections: [
        {
          id: mine.key_id,
          prefix: mine.key.slice(0, 8),
          last4: mine.key.slice(-4),
          app: "claude",
          app_name: "Claude",
          allowed_by: "Ada Lovelace",
          created_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
          last_used_at: used_at,
        },
      ],
    });
  });

  test("each connection carries the app it was made from, and null for both fields when that isn't known", async () => {
    const npo_id = await seed();
    await connect(npo_id, "Ada", "Lovelace", "chatgpt");
    await connect(npo_id, "Bo", "Diaz", "gemini");
    await connect(npo_id, "Cy", "Young");

    const apps = (await list(npo_id)).map((c) => [
      c.allowed_by,
      c.app,
      c.app_name,
    ]);

    expect(apps.sort()).toEqual([
      ["Ada Lovelace", "chatgpt", "ChatGPT"],
      ["Bo Diaz", "gemini", "Gemini"],
      ["Cy Young", null, null],
    ]);
  });
});

describe("DELETE /assistant-connections/{id}", () => {
  test("ending a connection drops it from the list, refuses its assistant, names nobody as ending it, and leaves the others", async () => {
    const npo_id = await seed();
    const ended = await connect(npo_id, "Ada", "Lovelace");
    const kept = await connect(npo_id, "Bo", "Diaz");

    const res = await call("DELETE", `/${ended.key_id}`, { npo_id });

    expect(res.status).toBe(204);
    expect((await list(npo_id)).map((c) => c.id)).toEqual([kept.key_id]);
    expect(await is_live(ended.key)).toBe(false);
    expect(await is_live(kept.key)).toBe(true);
    const [row] = await db()
      .select({ revoked_by: connector_keys.revoked_by })
      .from(connector_keys)
      .where(eq(connector_keys.id, ended.key_id));
    expect(row.revoked_by).toBeNull();
  });

  test("another nonprofit's, an ended and an unknown connection answer the same 404", async () => {
    const npo_id = await seed();
    const ended = await connect(npo_id, "Ada", "Lovelace");
    await call("DELETE", `/${ended.key_id}`, { npo_id });
    const foreign = await connect(await seed(), "Bo", "Other");

    const bodies = await Promise.all(
      [foreign.key_id, ended.key_id, "nope"].map(async (id) => {
        const res = await call("DELETE", `/${id}`, { npo_id });
        expect(res.status).toBe(404);
        return res.text();
      })
    );

    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0]).code).toBe("not_found");
    expect(await is_live(foreign.key)).toBe(true);
  });
});

describe("who may call", () => {
  // the site check's other cases: member-gate.test.ts, notification-address.test.ts
  test("a partner key that is not the site's own is 401 on both calls and ends nothing", async () => {
    const npo_id = await seed();
    const target = await connect(npo_id, "Ada", "Lovelace");
    const { key: token } = await mint_key(db() as never, {
      npo_id,
      minted_by: null,
    });

    for (const res of [
      await call("GET", "", { token }),
      await call("DELETE", `/${target.key_id}`, { token }),
    ]) {
      expect(await problem_of(res)).toEqual({
        status: 401,
        code: "key_invalid",
      });
    }
    expect(await is_live(target.key)).toBe(true);
  });
});

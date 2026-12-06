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
// the first read writes `availability.changed` and pushes it
vi.mock("$/kit/queue", () => ({ schedule: vi.fn(async () => {}) }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { partner_keys, partner_tenants, partner_members } = await import(
  "$/pg/schema/partner"
);
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { mint_key, revoke_key } = await import("$/partner/keys");
const { action } = await import("./api.partner.v1.members");
const { members_of, put_members } = await import("$/partner/members");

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
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-25T10:00:20.000Z"));
  report_error.mockReset();
  await db().delete(rate_limit_windows);
  await db().delete(partner_keys);
  await db().delete(partner_tenants);
  await db().delete(npos);
  await db().delete(user);
});

afterEach(() => {
  vi.useRealTimers();
});

const seed = async (over: Parameters<typeof seed_npo>[1] = {}) => {
  const staff = (await seed_user(db(), "ada@test.com"))!;
  const npo = (await seed_npo(db(), {
    registration_number: "EIN-MINE",
    ...over,
  }))!;
  const key = await mint_key(as_db(db()), {
    npo_id: npo.id,
    minted_by: staff.id,
  });
  return { staff, npo, key };
};

const put = (token: string | null, body: unknown) =>
  action({
    request: new Request("https://app.test/api/partner/v1/members", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    }),
    params: {},
    context: {},
  } as never);

const seed_second = async () => {
  const staff = (await seed_user(db(), "bo@test.com"))!;
  const npo = (await seed_npo(db(), {
    registration_number: "EIN-OTHER",
    name: "Other NPO",
  }))!;
  const key = await mint_key(as_db(db()), {
    npo_id: npo.id,
    minted_by: staff.id,
  });
  return { npo, key };
};

const put_raw = (token: string, body: string) =>
  action({
    request: new Request("https://app.test/api/partner/v1/members", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body,
    }),
    params: {},
    context: {},
  } as never);

const list = (id: number) => members_of(as_db(db()), id);

describe("PUT /api/partner/v1/members", () => {
  test("a first list is stored, normalised and de-duplicated, and the answer holds no email", async () => {
    const { npo, key } = await seed();
    const res = await put(key.key, {
      version: 1,
      members: [
        { email: " Ada@Test.com " },
        { email: "ada@test.com" },
        { email: "bo@test.com" },
      ],
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("@");
    expect(await list(npo.id)).toEqual(["ada@test.com", "bo@test.com"]);
  });

  test("a direct caller's mixed-case duplicates are stored lower-cased and once", async () => {
    const { npo } = await seed();
    await put_members(as_db(db()), npo.id, 1, [
      " Ada@Test.com ",
      "ADA@test.com",
      "bo@test.com",
    ]);
    expect(await list(npo.id)).toEqual(["ada@test.com", "bo@test.com"]);
  });

  test("a higher version replaces; an older or equal one changes nothing and answers 200", async () => {
    const { npo, key } = await seed();
    await put(key.key, { version: 2, members: [{ email: "a@test.com" }] });
    expect(
      (await put(key.key, { version: 3, members: [{ email: "b@test.com" }] }))
        .status
    ).toBe(200);
    expect(await list(npo.id)).toEqual(["b@test.com"]);
    for (const version of [3, 1]) {
      const res = await put(key.key, {
        version,
        members: [{ email: "c@test.com" }],
      });
      expect(res.status).toBe(200);
    }
    expect(await list(npo.id)).toEqual(["b@test.com"]);
    const [row] = await db().select().from(partner_members);
    expect(row?.version).toBe(3);
  });

  test("a malformed body is 422 and never echoes a value", async () => {
    const { key } = await seed();
    const bad = [
      { members: [] },
      { version: 1.5, members: [] },
      { version: "1", members: [] },
      { version: 1, members: [{ email: "not-an-email" }] },
      {
        version: 1,
        members: Array.from({ length: 501 }, (_, i) => ({
          email: `u${i}@test.com`,
        })),
      },
    ];
    for (const b of bad) {
      const res = await put(key.key, b);
      expect(res.status).toBe(422);
      expect(await res.text()).not.toContain("not-an-email");
    }
  });

  test("each key writes only its own nonprofit's list", async () => {
    const a = await seed();
    const b = await seed_second();
    await put(a.key.key, { version: 1, members: [{ email: "a@test.com" }] });
    expect(await list(a.npo.id)).toEqual(["a@test.com"]);
    expect(await list(b.npo.id)).toEqual([]);

    await put(b.key.key, { version: 1, members: [{ email: "b@test.com" }] });
    expect(await list(a.npo.id)).toEqual(["a@test.com"]);
    expect(await list(b.npo.id)).toEqual(["b@test.com"]);
  });

  test("an empty list clears an existing one", async () => {
    const { npo, key } = await seed();
    await put(key.key, { version: 1, members: [{ email: "a@test.com" }] });
    expect(await list(npo.id)).toEqual(["a@test.com"]);
    const res = await put(key.key, { version: 2, members: [] });
    expect(res.status).toBe(200);
    expect(await list(npo.id)).toEqual([]);
  });

  test("version 0 is accepted as a first write", async () => {
    const { npo, key } = await seed();
    const res = await put(key.key, {
      version: 0,
      members: [{ email: "a@test.com" }],
    });
    expect(res.status).toBe(200);
    expect(await list(npo.id)).toEqual(["a@test.com"]);
  });

  test("a rejected body writes nothing and leaves a stored list alone", async () => {
    const { npo, key } = await seed();
    const unrejected = { version: 1, members: [{ email: "a@test.com" }] };
    const bad = [
      { version: 2, members: [{ email: "b@test.com" }], extra: true },
      { version: 2, members: [{ email: "b@test.com", name: "Bo" }] },
    ];
    // nothing stored yet: a rejected body must not create a row
    for (const b of bad) await put(key.key, b);
    expect(await db().select().from(partner_members)).toEqual([]);

    await put(key.key, unrejected);
    for (const b of bad) await put(key.key, b);
    expect((await put_raw(key.key, "not json")).ok).toBe(false);
    expect((await put_raw(key.key, "")).ok).toBe(false);
    expect(await list(npo.id)).toEqual(["a@test.com"]);
    const [row] = await db().select().from(partner_members);
    expect(row?.version).toBe(1);
  });

  test("a bad key is 401", async () => {
    await seed();
    expect((await put("nope", { version: 1, members: [] })).status).toBe(401);
  });
});

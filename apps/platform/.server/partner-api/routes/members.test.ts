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
import type { TestDb } from "../../pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const report_error = vi.hoisted(() => vi.fn());

vi.mock("../../pg/db", () => ({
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
vi.mock("../../kit/queue", () => ({ schedule: vi.fn(async () => {}) }));

const { create_test_db } = await import("../../pg/test-utils/pglite");
const { user } = await import("../../pg/schema/auth");
const { npos } = await import("../../pg/schema/npo");
const { partner_keys, partner_tenants, partner_members } =
  await import("../../pg/schema/partner");
const { rate_limit_windows } = await import("../../pg/schema/rate-limit");
const { mint_key, revoke_key } = await import("../../partner/keys");
const { action } = await import("./members");
const { members_of, put_members } = await import("../../partner/members");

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
        { email: " Ada@Test.com ", money: true },
        { email: "ada@test.com", money: true },
        { email: "bo@test.com", money: true },
      ],
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("@");
    expect(await list(npo.id)).toEqual(["ada@test.com", "bo@test.com"]);
  });

  test("money is stored as a permission, and a member without it is still listed", async () => {
    const { npo, key } = await seed();
    const res = await put(key.key, {
      version: 1,
      members: [
        { email: "ada@test.com", money: true },
        { email: "bo@test.com", money: false },
      ],
    });
    expect(res.status).toBe(200);
    const [row] = await db().select().from(partner_members);
    expect(row?.members).toEqual([
      { email: "ada@test.com", permissions: ["money"] },
      { email: "bo@test.com", permissions: [] },
    ]);
    expect(await list(npo.id)).toEqual(["ada@test.com", "bo@test.com"]);
  });

  test("money is required and must be a boolean", async () => {
    const { key } = await seed();
    for (const member of [
      { email: "a@test.com" },
      { email: "a@test.com", money: "yes" },
      { email: "a@test.com", money: null },
    ]) {
      const res = await put(key.key, { version: 1, members: [member] });
      expect(res.status).toBe(422);
    }
    expect(await db().select().from(partner_members)).toEqual([]);
  });

  test("an apostrophe, plus tag and ampersand address are valid members", async () => {
    const { npo, key } = await seed();
    const res = await put(key.key, {
      version: 1,
      members: [
        { email: "O'Brien@example.org", money: true },
        { email: "ada+team@test.com", money: true },
        { email: "a&b@test.com", money: true },
      ],
    });
    expect(res.status).toBe(200);
    expect(await list(npo.id)).toEqual([
      "o'brien@example.org",
      "ada+team@test.com",
      "a&b@test.com",
    ]);
  });

  test("a direct caller's mixed-case duplicates are stored lower-cased and once", async () => {
    const { npo } = await seed();
    await put_members(as_db(db()), npo.id, 1, [
      { email: " Ada@Test.com ", money: true },
      { email: "ADA@test.com", money: true },
      { email: "bo@test.com", money: true },
    ]);
    expect(await list(npo.id)).toEqual(["ada@test.com", "bo@test.com"]);
  });

  test("a higher version replaces; an older or equal one changes nothing and answers 200", async () => {
    const { npo, key } = await seed();
    await put(key.key, {
      version: 2,
      members: [{ email: "a@test.com", money: true }],
    });
    expect(
      (
        await put(key.key, {
          version: 3,
          members: [{ email: "b@test.com", money: true }],
        })
      ).status
    ).toBe(200);
    expect(await list(npo.id)).toEqual(["b@test.com"]);
    for (const version of [3, 1]) {
      const res = await put(key.key, {
        version,
        members: [{ email: "c@test.com", money: true }],
      });
      expect(res.status).toBe(200);
    }
    expect(await list(npo.id)).toEqual(["b@test.com"]);
    const [row] = await db().select().from(partner_members);
    expect(row?.version).toBe(3);
  });

  test("a malformed body is 422 unprocessable, names the field by path and never echoes a value", async () => {
    const { key } = await seed();
    const too_many = Array.from({ length: 501 }, (_, i) => ({
      email: `u${i}@test.com`,
      money: true,
    }));
    const bad: [unknown, string][] = [
      [{ members: [] }, "version"],
      [{ version: 1.5, members: [] }, "version"],
      [{ version: "1", members: [] }, "version"],
      [
        { version: 1, members: [{ email: "not-an-email", money: true }] },
        "members.0.email",
      ],
      [{ version: 1, members: too_many }, "members"],
    ];
    for (const [b, path] of bad) {
      const res = await put(key.key, b);
      expect(res.status).toBe(422);
      const text = await res.text();
      expect(text).not.toContain("not-an-email");
      const body = JSON.parse(text);
      expect(body.code).toBe("unprocessable");
      expect(body.status).toBe(422);
      expect(body.errors).toEqual([{ path, message: "is not valid" }]);
    }
  });

  test("the list ceiling is 500 members, counted before de-duplication", async () => {
    const { npo, key } = await seed();
    const emails = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        email: `u${i}@test.com`,
        money: true,
      }));

    const full = await put(key.key, { version: 1, members: emails(500) });
    expect(full.status).toBe(200);
    expect(await list(npo.id)).toHaveLength(500);

    const same = await put(key.key, {
      version: 2,
      members: Array.from({ length: 500 }, () => ({
        email: "a@test.com",
        money: true,
      })),
    });
    expect(same.status).toBe(200);
    expect(await list(npo.id)).toEqual(["a@test.com"]);

    // 500 distinct + 1 duplicate is still over: the cap is on the body
    const over = await put(key.key, {
      version: 3,
      members: [...emails(500), { email: "u0@test.com", money: true }],
    });
    expect(over.status).toBe(422);
    expect(await list(npo.id)).toEqual(["a@test.com"]);
  });

  test("version is accepted up to the int4 ceiling and rejected past it or below zero", async () => {
    const { npo, key } = await seed();
    const members = [{ email: "a@test.com", money: true }];
    for (const version of [2 ** 31, -1]) {
      const res = await put(key.key, { version, members });
      expect(res.status).toBe(422);
      expect((await res.json()).errors).toEqual([
        { path: "version", message: "is not valid" },
      ]);
    }
    expect(await db().select().from(partner_members)).toEqual([]);

    const res = await put(key.key, { version: 2 ** 31 - 1, members });
    expect(res.status).toBe(200);
    expect(await list(npo.id)).toEqual(["a@test.com"]);
    const [row] = await db().select().from(partner_members);
    expect(row?.version).toBe(2 ** 31 - 1);
  });

  test("each key writes only its own nonprofit's list", async () => {
    const a = await seed();
    const b = await seed_second();
    await put(a.key.key, {
      version: 1,
      members: [{ email: "a@test.com", money: true }],
    });
    expect(await list(a.npo.id)).toEqual(["a@test.com"]);
    expect(await list(b.npo.id)).toEqual([]);

    await put(b.key.key, {
      version: 1,
      members: [{ email: "b@test.com", money: true }],
    });
    expect(await list(a.npo.id)).toEqual(["a@test.com"]);
    expect(await list(b.npo.id)).toEqual(["b@test.com"]);
  });

  test("an empty list clears an existing one", async () => {
    const { npo, key } = await seed();
    await put(key.key, {
      version: 1,
      members: [{ email: "a@test.com", money: true }],
    });
    expect(await list(npo.id)).toEqual(["a@test.com"]);
    const res = await put(key.key, { version: 2, members: [] });
    expect(res.status).toBe(200);
    expect(await list(npo.id)).toEqual([]);
  });

  test("version 0 is accepted as a first write", async () => {
    const { npo, key } = await seed();
    const res = await put(key.key, {
      version: 0,
      members: [{ email: "a@test.com", money: true }],
    });
    expect(res.status).toBe(200);
    expect(await list(npo.id)).toEqual(["a@test.com"]);
  });

  test("a rejected body writes nothing and leaves a stored list alone", async () => {
    const { npo, key } = await seed();
    const unrejected = {
      version: 1,
      members: [{ email: "a@test.com", money: true }],
    };
    const bad = [
      {
        version: 2,
        members: [{ email: "b@test.com", money: true }],
        extra: true,
      },
      {
        version: 2,
        members: [{ email: "b@test.com", money: true, name: "Bo" }],
      },
    ];
    // nothing stored yet: a rejected body must not create a row
    for (const b of bad) expect((await put(key.key, b)).status).toBe(422);
    expect(await db().select().from(partner_members)).toEqual([]);

    await put(key.key, unrejected);
    for (const b of bad) expect((await put(key.key, b)).status).toBe(422);
    for (const raw of ["not json", ""]) {
      const res = await put_raw(key.key, raw);
      expect(res.status).toBe(422);
      const body = await res.json();
      expect(body.code).toBe("unprocessable");
      expect(body.detail).toBe("The body is not JSON.");
    }
    expect(await list(npo.id)).toEqual(["a@test.com"]);
    const [row] = await db().select().from(partner_members);
    expect(row?.version).toBe(1);
  });

  test("a missing, unknown or invalid-body-with-bad-key request is 401 key_invalid, never 422", async () => {
    const { npo } = await seed();
    const valid = {
      version: 1,
      members: [{ email: "a@test.com", money: true }],
    };
    const cases: [string | null, unknown][] = [
      [null, valid],
      ["nope", valid],
      ["nope", { version: "x" }],
      [null, { version: "x" }],
    ];
    for (const [token, body] of cases) {
      const res = await put(token, body);
      expect(res.status).toBe(401);
      expect((await res.json()).code).toBe("key_invalid");
    }
    expect(await list(npo.id)).toEqual([]);
  });
});

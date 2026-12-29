import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import type { TestDb } from "$/pg/test-utils/pglite";

const t = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => ({
  db: new Proxy({}, { get: (_, p) => Reflect.get(t.current!.db, p) }),
}));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { mint_key } = await import("$/partner/keys");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { npos } = await import("$/pg/schema/npo");
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { LIST_WRITE_QUOTA, READ_QUOTA } = await import("../partner/gate");
const { partner_api } = await import("../app");

const db = () => t.current!.db;

beforeAll(async () => {
  t.current = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t.current?.client.close();
});
beforeEach(() => {
  report_error.mockReset();
});

let n = 0;
/** a nonprofit whose live hosted site calls with `token`. `mint` makes the
 * nonprofit another key, which no site uses */
const seed = async (receipt_msg: string | null = null) => {
  n += 1;
  const staff = (await seed_user(db(), `staff-${n}@example.org`))!;
  const { id } = (await seed_npo(db(), {
    registration_number: `receipt-${n}`,
    name: `Receipt ${n}`,
    receipt_msg,
  }))!;
  const mint = () =>
    mint_key(db() as unknown as Parameters<typeof mint_key>[0], {
      npo_id: id,
      minted_by: staff.id,
    });
  const key = await mint();
  await db()
    .insert(hosted_sites)
    .values({
      npo_id: id,
      label: `site-${id}`,
      state: "live",
      partner_key_id: key.id,
    });
  return { id, key_id: key.id, token: key.key, mint };
};

const call = (method: string, token: string, body?: string) =>
  partner_api.fetch(
    new Request("https://app.test/api/partner/v1/receipt-message", {
      method,
      headers: { authorization: `Bearer ${token}` },
      body,
    }),
    {}
  );
const get = (token: string) => call("GET", token);
const put = (token: string, message: unknown) =>
  call("PUT", token, JSON.stringify({ message }));

const row_of = async (id: number) => {
  const [row] = await db().select().from(npos).where(eq(npos.id, id));
  return row!;
};
const stored = async (id: number) => (await row_of(id)).receipt_msg;
const answer = async (res: Response) => [res.status, await res.json()];

describe("PUT /receipt-message", () => {
  test("a site saves its own nonprofit's message and nothing else on any record", async () => {
    const mine = await seed("Old words");
    const other = await seed("Theirs");
    const before = await row_of(mine.id);
    const other_before = await row_of(other.id);

    const res = await put(mine.token, "Thank you.\nSee you in spring.");

    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await answer(res)).toEqual([
      200,
      { message: "Thank you.\nSee you in spring." },
    ]);
    // the receipt prints this column
    expect(await row_of(mine.id)).toEqual({
      ...before,
      receipt_msg: "Thank you.\nSee you in spring.",
    });
    expect(await row_of(other.id)).toEqual(other_before);
  });

  test("every line break becomes \\n and both ends are trimmed", async () => {
    const { id, token } = await seed();

    const res = await put(token, " \r\nDear friend,\r\n\r\nthank\ryou.\n ");

    const clean = "Dear friend,\n\nthank\nyou.";
    expect(await answer(res)).toEqual([200, { message: clean }]);
    expect(await stored(id)).toBe(clean);
  });

  test.each([[""], [" \r\n "], [null]])(
    "%j clears the message",
    async (empty) => {
      const { id, token } = await seed("Old words");

      expect(await answer(await put(token, empty))).toEqual([
        200,
        { message: null },
      ]);
      expect(await stored(id)).toBeNull();
    }
  );

  test("500 characters after clean-up are saved, and 501 are refused", async () => {
    const { id, token } = await seed();
    // 500 with one-character breaks, 753 as sent. the emoji counts as two
    const lines = `${"a\r\n".repeat(249)}💙`;
    const longest = `${"a\n".repeat(249)}💙`;

    const fits = await put(token, `  ${lines}\r\n`);
    expect(await answer(fits)).toEqual([200, { message: longest }]);

    const over = await put(token, `${lines}a`);
    expect(await answer(over)).toEqual([
      422,
      expect.objectContaining({
        code: "unprocessable",
        errors: [
          { path: "message", message: "must be at most 500 characters" },
        ],
      }),
    ]);
    expect(await stored(id)).toBe(longest);
  });

  test.each([
    ["no message", "{}"],
    ["a number", '{"message":5}'],
    ["null alone", "null"],
    ["a body that is not JSON", "{not-json"],
  ])("%s is refused, naming `message`", async (_, body) => {
    const { id, token } = await seed("Old words");

    expect(await answer(await call("PUT", token, body))).toEqual([
      422,
      expect.objectContaining({
        code: "unprocessable",
        errors: [
          {
            path: "message",
            message: "must be text, or null for no message",
          },
        ],
      }),
    ]);
    expect(await stored(id)).toBe("Old words");
    expect(report_error).not.toHaveBeenCalled();
  });
});

describe("GET /receipt-message", () => {
  test("a site reads its own nonprofit's message", async () => {
    const mine = await seed("Mine");
    await seed("Theirs");

    const res = await get(mine.token);

    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await answer(res)).toEqual([200, { message: "Mine" }]);
  });

  test.each([[null], [""], [" \n"]])(
    "a stored %j reads as null",
    async (receipt_msg) => {
      const { token } = await seed(receipt_msg);
      expect(await answer(await get(token))).toEqual([200, { message: null }]);
    }
  );
});

describe("who may call", () => {
  test("a site on the Service Binding, with no key of its own, saves and reads its nonprofit's message", async () => {
    const { id } = await seed("Old words");
    await db()
      .update(hosted_sites)
      .set({ partner_key_id: null })
      .where(eq(hosted_sites.npo_id, id));
    const bound = (method: string, body?: string) =>
      partner_api.fetch(
        new Request("https://app.test/api/partner/v1/receipt-message", {
          method,
          body,
        }),
        { npo_id: id }
      );

    expect(await answer(await bound("GET"))).toEqual([
      200,
      { message: "Old words" },
    ]);
    expect(await answer(await bound("PUT", '{"message":"New words"}'))).toEqual(
      [200, { message: "New words" }]
    );
    expect(await stored(id)).toBe("New words");
  });

  test("the nonprofit's other keys neither read nor save", async () => {
    const { id, mint } = await seed("Old words");
    const other = await mint();

    for (const res of [
      await get(other.key),
      await put(other.key, "New words"),
    ]) {
      expect(await answer(res)).toEqual([
        401,
        expect.objectContaining({ code: "key_invalid" }),
      ]);
    }
    expect(await stored(id)).toBe("Old words");
  });

  test("reads and saves are limited apart, and a save over the limit is not stored", async () => {
    // one window for every call
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-29T10:00:30Z"),
    });
    onTestFinished(() => void vi.useRealTimers());
    const { id, key_id, token } = await seed("Old words");
    const spend = async (bucket: "read" | "list_write", count: number) => {
      await db()
        .update(rate_limit_windows)
        .set({ count })
        .where(eq(rate_limit_windows.key, `partner:${bucket}:${key_id}`));
    };
    const limited = async (res: Response) => {
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await answer(res)).toEqual([
        429,
        expect.objectContaining({ code: "rate_limited" }),
      ]);
    };

    expect((await put(token, "Old words")).status).toBe(200);
    await spend("list_write", LIST_WRITE_QUOTA.max);
    await limited(await put(token, "New words"));
    expect(await stored(id)).toBe("Old words");

    expect((await get(token)).status).toBe(200);
    await spend("read", READ_QUOTA.max);
    await limited(await get(token));
  });
});

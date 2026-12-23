import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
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

const { create_test_db } = await import("../../pg/test-utils/pglite");
const { user } = await import("../../pg/schema/auth");
const { npos } = await import("../../pg/schema/npo");
const { partner_webhook_endpoints: endpoints } =
  await import("../../pg/schema/partner");
const { rate_limit_windows } = await import("../../pg/schema/rate-limit");
const { EVENT_TYPES } = await import("../../partner/event-types");
const { call, seed_two, shown_last4 } =
  await import("../../partner/webhook-test-utils");
const { loader, action } = await import("./webhook-endpoints");

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  report_error.mockReset();
  await db().delete(rate_limit_windows);
  await db().delete(endpoints);
  await db().delete(npos);
  await db().delete(user);
});

const post = (token: string | null, body: unknown) =>
  call(action, "POST", token, { body });
const get = (token: string | null) => call(loader, "GET", token);

describe("/api/partner/v1/webhook-endpoints", () => {
  test("a create answers 201 with the endpoint awaiting its test and the full secret, uncached", async () => {
    const { mine } = await seed_two(test_db.current!);

    const res = await post(mine.key, { url: "https://hooks.example.org/in" });

    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({
      url: "https://hooks.example.org/in",
      state: "awaiting_test",
      test_required: true,
      secret: expect.stringMatching(/^whsec_/),
    });
    expect(body.types).toEqual([...EVENT_TYPES]);
    expect(body.last4).toBe(shown_last4(body.secret));
    // exactly the view and the secret: no sealed column, no nonprofit id
    expect(Object.keys(body).sort()).toEqual(
      [
        ...[
          "consecutive_failures",
          "created_at",
          "id",
          "last4",
          "last_failure_at",
          "last_failure_status",
          "last_success_at",
          "state",
          "test_required",
          "types",
          "updated_at",
          "url",
        ],
        "secret",
      ].sort()
    );
    const [row] = await db().select().from(endpoints);
    expect(row.npo_id).toBe(mine.npo);
  });

  test("the list shows the key's own endpoints, never a secret, and never another nonprofit's", async () => {
    const { mine, theirs } = await seed_two(test_db.current!);
    const made = await (
      await post(mine.key, {
        url: "https://a.example.org/in",
        types: ["payout.settled"],
      })
    ).json();
    await post(theirs.key, { url: "https://b.example.org/in" });

    const res = await get(mine.key);

    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(made.secret);
    const body = JSON.parse(text);
    expect(body.endpoints).toHaveLength(1);
    expect(body.endpoints[0]).toMatchObject({
      id: made.id,
      types: ["payout.settled"],
      last4: made.last4,
    });
    expect(body.endpoints[0]).not.toHaveProperty("secret");
  });

  test("the fourth endpoint is refused with the count and the limit", async () => {
    const { mine } = await seed_two(test_db.current!);
    for (const h of ["a", "b", "c"]) {
      expect(
        (await post(mine.key, { url: `https://${h}.example.org/in` })).status
      ).toBe(201);
    }

    const res = await post(mine.key, { url: "https://d.example.org/in" });

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: "endpoint_limit",
      count: 3,
      limit: 3,
    });
    const listed = (await (await get(mine.key)).json()).endpoints;
    expect(listed).toHaveLength(3);
    // oldest first
    expect(listed.map((e: { url: string }) => e.url)).toEqual([
      "https://a.example.org/in",
      "https://b.example.org/in",
      "https://c.example.org/in",
    ]);
  });

  test("a url that is not https on a public host, or an unknown type, is a 400 naming the field", async () => {
    const { mine } = await seed_two(test_db.current!);

    const bad_url = await post(mine.key, {
      url: "http://hooks.example.org/in",
    });
    expect(bad_url.status).toBe(400);
    expect(await bad_url.json()).toMatchObject({
      code: "invalid_request",
      errors: [{ path: "url" }],
    });
    const bad_type = await post(mine.key, {
      url: "https://hooks.example.org/in",
      types: ["payment.settled", "test.ping"],
    });
    expect(bad_type.status).toBe(400);
    expect(await bad_type.json()).toMatchObject({
      errors: [{ path: "types.1" }],
    });
    for (const body of [
      {},
      { url: "https://h.example.org", extra: 1 },
      { url: "https://h.example.org", types: [] },
      {
        url: "https://h.example.org",
        types: ["payment.settled", "payment.settled"],
      },
      { url: `https://h.example.org/${"a".repeat(2100)}` },
    ]) {
      expect((await post(mine.key, body)).status).toBe(400);
    }
    expect((await (await get(mine.key)).json()).endpoints).toEqual([]);
  });

  test("a body that is not json is a 400 that says so", async () => {
    const { mine } = await seed_two(test_db.current!);
    const res = await call(action, "POST", mine.key, { body: undefined });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "invalid_request",
      detail: "The body is not JSON.",
    });
  });

  test("nonprofit comes from the key: a body field naming another is refused, not obeyed", async () => {
    const { mine, theirs } = await seed_two(test_db.current!);
    const res = await post(mine.key, {
      url: "https://hooks.example.org/in",
      npo_id: theirs.npo,
    });
    expect(res.status).toBe(400);
    expect(await db().select().from(endpoints)).toEqual([]);
  });

  test("no key is a 401, and other methods are not_found", async () => {
    await seed_two(test_db.current!);
    expect((await get(null)).status).toBe(401);
    expect((await post(null, {})).status).toBe(401);
    const put = await call(action, "PUT", null);
    expect(put.status).toBe(404);
  });

  test("a create is charged to the list-and-write bucket", async () => {
    const { mine } = await seed_two(test_db.current!);
    await post(mine.key, { url: "https://hooks.example.org/in" });
    const rows = await db().select().from(rate_limit_windows);
    expect(
      rows.map((r) => r.key).some((k) => k.startsWith("partner:list_write:"))
    ).toBe(true);
  });
});

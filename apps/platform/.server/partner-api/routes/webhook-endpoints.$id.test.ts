import { eq, sql } from "drizzle-orm";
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
const {
  partner_events,
  partner_webhook_deliveries: deliveries,
  partner_webhook_endpoints: endpoints,
} = await import("../../pg/schema/partner");
const { rate_limit_windows } = await import("../../pg/schema/rate-limit");
const { create_endpoint } = await import("../../partner/webhook-endpoints");
const { call, insert_event, seed_two, shown_last4 } =
  await import("../../partner/webhook-test-utils");

const db = () => test_db.current!.db;
type Pg = Parameters<typeof create_endpoint>[0];

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  report_error.mockReset();
  await db().delete(rate_limit_windows);
  await db().delete(partner_events);
  await db().delete(endpoints);
  await db().delete(npos);
  await db().delete(user);
});

/** an endpoint for the nonprofit, in the given state */
const seed_endpoint = async (
  npo_id: number,
  state: "enabled" | "paused" | "disabled" | "awaiting_test" = "enabled",
  url = "https://hooks.example.org/in"
) => {
  const r = await create_endpoint(db() as unknown as Pg, { npo_id, url });
  if (!r.ok) throw new Error("create failed");
  await db()
    .update(endpoints)
    .set({ state, created_at: sql`now() - interval '120 days'` })
    .where(eq(endpoints.id, r.endpoint.id));
  return r;
};
const { loader, action } = await import("./webhook-endpoints.$id");

const get = (key: string | null, id: string) =>
  call(loader, "GET", key, { path: `/${id}`, params: { id } });
const patch = (key: string | null, id: string, body: unknown) =>
  call(action, "PATCH", key, { path: `/${id}`, params: { id }, body });
const del = (key: string | null, id: string) =>
  call(action, "DELETE", key, { path: `/${id}`, params: { id } });

describe("/api/partner/v1/webhook-endpoints/{id}", () => {
  test("a get answers the endpoint with its last4 and no secret", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);

    const res = await get(mine.key, e.endpoint.id);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(text).not.toContain(e.secret);
    expect(JSON.parse(text)).toMatchObject({
      id: e.endpoint.id,
      state: "enabled",
      last4: shown_last4(e.secret),
    });
    expect(Object.keys(JSON.parse(text)).sort()).toEqual([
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
    ]);
  });

  test("another nonprofit's id is the same not_found as no id, for every verb", async () => {
    const { mine, theirs } = await seed_two(test_db.current!);
    const other = await seed_endpoint(theirs.npo);
    const missing = "00000000-0000-4000-8000-000000000000";
    const before = await db().select().from(endpoints);

    for (const id of [other.endpoint.id, missing, "not-a-uuid"]) {
      for (const res of [
        await get(mine.key, id),
        await patch(mine.key, id, { types: ["payout.settled"] }),
        await patch(mine.key, id, { paused: true }),
        await del(mine.key, id),
      ]) {
        expect(res.status).toBe(404);
        expect((await res.json()).code).toBe("not_found");
      }
    }
    expect(await db().select().from(endpoints)).toEqual(before);
  });

  test("every verb acts on the named endpoint only, never on the nonprofit's others", async () => {
    const { mine } = await seed_two(test_db.current!);
    const named = await seed_endpoint(mine.npo);
    const other = await seed_endpoint(
      mine.npo,
      "enabled",
      "https://b.example.org/in"
    );
    const ev = await insert_event(test_db.current!, mine.npo);
    await db().insert(deliveries).values({
      endpoint_id: other.endpoint.id,
      event_id: ev,
      event_type: "payment.settled",
      result: "delivered",
      attempts: 1,
    });
    const snapshot = async () =>
      (await db().select().from(endpoints))
        .filter((e) => e.id === other.endpoint.id)
        .map((e) => ({ ...e, updated_at: undefined }));
    const before = await snapshot();

    expect(
      (await get(mine.key, named.endpoint.id).then((r) => r.json())).id
    ).toBe(named.endpoint.id);
    await patch(mine.key, named.endpoint.id, { types: ["payout.settled"] });
    await patch(mine.key, named.endpoint.id, { paused: true });
    await patch(mine.key, named.endpoint.id, {
      url: "https://moved.example.org/in",
    });
    expect(await snapshot()).toEqual(before);

    expect((await del(mine.key, named.endpoint.id)).status).toBe(204);
    expect(await snapshot()).toEqual(before);
    // the sibling and its delivery survive the delete
    expect(await db().select().from(deliveries)).toHaveLength(1);
  });

  test("a patch changes the url, which sends the endpoint back to its test; types alone do not", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);

    const types = await patch(mine.key, e.endpoint.id, {
      types: ["payout.settled"],
    });
    expect(await types.json()).toMatchObject({
      state: "enabled",
      test_required: false,
      types: ["payout.settled"],
    });
    const url = await patch(mine.key, e.endpoint.id, {
      url: "https://new.example.org/in",
    });
    expect(url.status).toBe(200);
    expect(await url.json()).toMatchObject({
      url: "https://new.example.org/in",
      state: "awaiting_test",
      test_required: true,
    });
  });

  test("pause and resume answer the new state, and resume refuses an endpoint that never passed its test", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);

    expect(
      (await (await patch(mine.key, e.endpoint.id, { paused: true })).json())
        .state
    ).toBe("paused");
    expect(
      (await (await patch(mine.key, e.endpoint.id, { paused: false })).json())
        .state
    ).toBe("enabled");

    const waiting = await seed_endpoint(
      mine.npo,
      "awaiting_test",
      "https://w.example.org/in"
    );
    const res = await patch(mine.key, waiting.endpoint.id, { paused: false });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_request");
    // a disabled endpoint is refused both ways, and the same state twice is
    // a plain 200
    const off = await seed_endpoint(
      mine.npo,
      "disabled",
      "https://d.example.org/in"
    );
    for (const paused of [true, false]) {
      const r = await patch(mine.key, off.endpoint.id, { paused });
      expect([paused, r.status]).toEqual([paused, 400]);
    }
    expect(
      (await patch(mine.key, e.endpoint.id, { paused: false })).status
    ).toBe(200);
    expect(
      (await patch(mine.key, e.endpoint.id, { paused: true })).status
    ).toBe(200);
    expect(
      (await patch(mine.key, e.endpoint.id, { paused: true })).status
    ).toBe(200);
    // and cannot be paused either, so a pause never skips its test
    const pause = await patch(mine.key, waiting.endpoint.id, { paused: true });
    expect(pause.status).toBe(400);
    expect((await pause.json()).code).toBe("invalid_request");
    expect(
      (await get(mine.key, waiting.endpoint.id).then((r) => r.json())).state
    ).toBe("awaiting_test");
  });

  test("a patch that is empty, mixes pause with a url, or names an unknown field is a 400 and changes nothing", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    const before = await db().select().from(endpoints);
    for (const body of [
      {},
      { paused: true, url: "https://x.example.org/in" },
      { paused: false, types: ["payout.settled"] },
      { npo_id: 1 },
      { url: "http://x.example.org/in" },
      { types: [] },
    ]) {
      const res = await patch(mine.key, e.endpoint.id, body);
      expect([JSON.stringify(body), res.status]).toEqual([
        JSON.stringify(body),
        400,
      ]);
      const problem = await res.json();
      expect(problem.code).toBe("invalid_request");
      expect(problem.errors.length).toBeGreaterThan(0);
    }
    expect(await db().select().from(endpoints)).toEqual(before);
  });

  test("a delete answers 204, takes the deliveries with it, and a second call is not_found, never a 500", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    const ev = await insert_event(test_db.current!, mine.npo);
    await db().insert(deliveries).values({
      endpoint_id: e.endpoint.id,
      event_id: ev,
      event_type: "payment.settled",
      result: "retrying",
    });

    const first = await del(mine.key, e.endpoint.id);
    expect(first.status).toBe(204);
    expect(await first.text()).toBe("");
    expect(await db().select().from(deliveries)).toEqual([]);

    const second = await del(mine.key, e.endpoint.id);
    expect(second.status).toBe(404);
    expect((await second.json()).code).toBe("not_found");
    expect(report_error).not.toHaveBeenCalled();
  });

  test("no key is a 401, and a verb the route does not take is not_found", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    expect((await get(null, e.endpoint.id)).status).toBe(401);
    expect((await del(null, e.endpoint.id)).status).toBe(401);
    const post = await call(action, "POST", mine.key, {
      params: { id: e.endpoint.id },
    });
    expect(post.status).toBe(404);
  });
});

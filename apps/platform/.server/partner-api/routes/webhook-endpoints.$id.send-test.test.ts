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
const { call, seed_two } = await import("../../partner/webhook-test-utils");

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
const { loader, action } = await import("./webhook-endpoints.$id.send-test");

const send = (key: string | null, id: string) =>
  call(action, "POST", key, { path: `/${id}/test`, params: { id } });

// a test never leaves the machine here: each endpoint's url is one the send
// refuses before any lookup
const refused = (npo_id: number) =>
  seed_endpoint(npo_id, "awaiting_test").then(async (e) => {
    await db()
      .update(endpoints)
      .set({ url: "http://10.0.0.1/in" })
      .where(eq(endpoints.id, e.endpoint.id));
    return e;
  });

describe("/api/partner/v1/webhook-endpoints/{id}/test", () => {
  test("answers why nothing could be sent, records the test in the log, and leaves the endpoint waiting", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await refused(mine.npo);

    const res = await send(mine.key, e.endpoint.id);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      delivered: false,
      status: null,
      at: expect.any(String),
      excerpt: "",
      reason: "refused_url",
      endpoint: expect.objectContaining({
        id: e.endpoint.id,
        state: "awaiting_test",
      }),
    });
    const [row] = await db().select().from(deliveries);
    expect(row).toMatchObject({ event_type: "test.ping", result: "failed" });
    expect(await db().select().from(partner_events)).toEqual([]);
  });

  test("another nonprofit's endpoint is not_found and nothing is recorded", async () => {
    const { mine, theirs } = await seed_two(test_db.current!);
    const other = await refused(theirs.npo);
    const res = await send(mine.key, other.endpoint.id);
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("not_found");
    expect(await db().select().from(deliveries)).toEqual([]);
  });

  test("no key is a 401, a get is not_found", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await refused(mine.npo);
    expect((await send(null, e.endpoint.id)).status).toBe(401);
    expect((await call(loader, "GET", mine.key, { params: {} })).status).toBe(
      404
    );
  });
});

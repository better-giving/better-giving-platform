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
const { call, insert_event, seed_two } =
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
const { loader, action } = await import("./webhook-endpoints.$id.deliveries");

const list = (key: string | null, id: string, query = "") =>
  call(loader, "GET", key, {
    path: `/${id}/deliveries${query}`,
    params: { id },
  });

const seed_log = async (npo: number, endpoint_id: string, count: number) => {
  for (let i = 0; i < count; i++) {
    const ev = await insert_event(test_db.current!, npo);
    await db()
      .insert(deliveries)
      .values({
        endpoint_id,
        event_id: ev,
        event_type: "payment.settled",
        result: i % 2 === 0 ? "delivered" : "abandoned",
        attempts: 1,
        last_status: i % 2 === 0 ? 204 : 500,
        occurred_at: new Date(Date.now() - (count - i) * 1000).toISOString(),
      });
  }
};

describe("/api/partner/v1/webhook-endpoints/{id}/deliveries", () => {
  test("pages newest first with a cursor, each row carrying event, type, attempts, status, next retry and result", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    await seed_log(mine.npo, e.endpoint.id, 5);

    const first = await list(mine.key, e.endpoint.id, "?limit=2");
    expect(first.status).toBe(200);
    const page = await first.json();
    expect(page.deliveries).toHaveLength(2);
    expect(page.deliveries[0]).toEqual({
      event_id: expect.any(String),
      type: "payment.settled",
      result: "delivered",
      attempts: 1,
      last_attempt_at: expect.any(String),
      last_status: 204,
      next_attempt_at: null,
      created_at: expect.any(String),
    });
    expect(page.next_cursor).toEqual(expect.any(String));

    const seen = page.deliveries.map((d: { event_id: string }) => d.event_id);
    let cursor: string | null = page.next_cursor;
    while (cursor) {
      const next = await (
        await list(mine.key, e.endpoint.id, `?limit=2&cursor=${cursor}`)
      ).json();
      seen.push(
        ...next.deliveries.map((d: { event_id: string }) => d.event_id)
      );
      cursor = next.next_cursor;
    }
    expect(seen).toHaveLength(5);
    const stored = await db().select().from(deliveries);
    expect(seen).toEqual(
      stored
        .sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))
        .map((d) => d.event_id)
    );
  });

  test("rows sharing one event time page by id with none repeated or lost, and another endpoint's rows never appear", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    const sibling = await seed_endpoint(
      mine.npo,
      "enabled",
      "https://b.example.org/in"
    );
    const at = new Date(Date.now() - 5000).toISOString();
    for (const endpoint_id of [e.endpoint.id, sibling.endpoint.id]) {
      for (let i = 0; i < 4; i++) {
        await db()
          .insert(deliveries)
          .values({
            endpoint_id,
            event_id: `evt_${endpoint_id === e.endpoint.id ? "mine" : "sib"}_${i}`,
            event_type: "payment.settled",
            result: "delivered",
            attempts: 1,
            occurred_at: at,
            last_attempt_at: at,
          });
      }
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const q: string = `?limit=3${cursor ? `&cursor=${cursor}` : ""}&result=delivered`;
      const body = await (await list(mine.key, e.endpoint.id, q)).json();
      seen.push(
        ...body.deliveries.map((d: { event_id: string }) => d.event_id)
      );
      cursor = body.next_cursor;
    } while (cursor);
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(4);
    expect(seen.every((id) => id.startsWith("evt_mine_"))).toBe(true);
  });

  test("a page is 50 rows unless asked otherwise, with a cursor for the rest", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    await db()
      .insert(deliveries)
      .values(
        Array.from({ length: 51 }, (_, i) => ({
          endpoint_id: e.endpoint.id,
          event_id: `evt_page_${i}`,
          event_type: "payment.settled",
          result: "delivered" as const,
          attempts: 1,
          occurred_at: new Date(Date.now() - (60 - i) * 1000).toISOString(),
        }))
      );
    const body = await (await list(mine.key, e.endpoint.id)).json();
    expect(body.deliveries).toHaveLength(50);
    expect(body.next_cursor).toEqual(expect.any(String));
    const rest = await (
      await list(mine.key, e.endpoint.id, `?cursor=${body.next_cursor}`)
    ).json();
    expect(rest.deliveries).toHaveLength(1);
    expect(rest.next_cursor).toBeNull();
  });

  test("limit=100 is accepted", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    expect((await list(mine.key, e.endpoint.id, "?limit=100")).status).toBe(
      200
    );
  });

  test("filters by result", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    await seed_log(mine.npo, e.endpoint.id, 5);

    const body = await (
      await list(mine.key, e.endpoint.id, "?result=abandoned")
    ).json();

    expect(body.deliveries).toHaveLength(2);
    expect(
      body.deliveries.every((d: { result: string }) => d.result === "abandoned")
    ).toBe(true);
    expect(body.next_cursor).toBeNull();
  });

  test("a result, limit or cursor it can't read is a 400", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    for (const q of [
      "?result=nope",
      "?limit=0",
      "?limit=101",
      "?limit=x",
      "?cursor=",
      "?cursor=garbage",
      `?cursor=${Buffer.from("1|00000000-0000-4000-8000-000000000000").toString("base64url")}`,
      `?cursor=${Buffer.from("2026-01-02T03:04:05.000Z|not-a-uuid").toString("base64url")}`,
    ]) {
      const res = await list(mine.key, e.endpoint.id, q);
      expect([q, res.status]).toEqual([q, 400]);
      expect((await res.json()).code).toBe("invalid_request");
    }
  });

  test("another nonprofit's endpoint is not_found, and no key is a 401", async () => {
    const { mine, theirs } = await seed_two(test_db.current!);
    const other = await seed_endpoint(theirs.npo);
    await seed_log(theirs.npo, other.endpoint.id, 2);
    const res = await list(mine.key, other.endpoint.id);
    expect(res.status).toBe(404);
    expect((await list(null, other.endpoint.id)).status).toBe(401);
    expect(
      (await call(action, "POST", mine.key, { params: { id: "x" } })).status
    ).toBe(404);
  });
});

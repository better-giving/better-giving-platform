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

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { user } = await import("$/pg/schema/auth");
const { npos } = await import("$/pg/schema/npo");
const { partner_events, partner_webhook_endpoints: endpoints } = await import(
  "$/pg/schema/partner"
);
const { rate_limit_windows } = await import("$/pg/schema/rate-limit");
const { create_endpoint } = await import("$/partner/webhook-endpoints");
const { call, seed_two, shown_last4 } = await import(
  "$/partner/webhook-test-utils"
);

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
const { loader, action } = await import(
  "./api.partner.v1.webhook-endpoints_.$id.rotate-secret"
);

const rotate = (key: string | null, id: string) =>
  call(action, "POST", key, { path: `/${id}/rotate-secret`, params: { id } });

describe("/api/partner/v1/webhook-endpoints/{id}/rotate-secret", () => {
  test("answers the new secret once, with the old one's last4 and the end of the overlap", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);

    const res = await rotate(mine.key, e.endpoint.id);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain(e.secret);
    expect(body).not.toHaveProperty("previous_secret");
    expect(body.secret).toMatch(/^whsec_/);
    expect(body.secret).not.toBe(e.secret);
    expect(body).toMatchObject({
      id: e.endpoint.id,
      last4: shown_last4(body.secret),
      previous_last4: shown_last4(e.secret),
      previous_secret_until: expect.any(String),
    });
    const hours =
      (Date.parse(body.previous_secret_until) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
  });

  test("a second rotation inside the overlap is a 409 rotation_in_flight naming when it lapses, and changes nothing", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    const first = await (await rotate(mine.key, e.endpoint.id)).json();
    const [before] = await db().select().from(endpoints);

    const res = await rotate(mine.key, e.endpoint.id);

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({
      code: "rotation_in_flight",
      previous_secret_until: first.previous_secret_until,
    });
    expect(JSON.stringify(body)).not.toContain(first.secret);
    expect(await db().select().from(endpoints)).toEqual([before]);
  });

  test("a rotation after the overlap has lapsed succeeds", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    const first = await (await rotate(mine.key, e.endpoint.id)).json();
    await db()
      .update(endpoints)
      .set({ previous_secret_until: sql`now() - interval '1 second'` })
      .where(eq(endpoints.id, e.endpoint.id));
    const res = await rotate(mine.key, e.endpoint.id);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.secret).toMatch(/^whsec_/);
    expect(body.secret).not.toBe(first.secret);
    // the one in use until now is the previous one
    expect(body.previous_last4).toBe(shown_last4(first.secret));
  });

  test("a read after the rotation shows both last4s and neither secret", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    const { secret } = await (await rotate(mine.key, e.endpoint.id)).json();
    const { loader: get } = await import(
      "./api.partner.v1.webhook-endpoints_.$id"
    );

    const text = await (
      await call(get, "GET", mine.key, { params: { id: e.endpoint.id } })
    ).text();

    expect(text).not.toContain(secret);
    expect(text).not.toContain(e.secret);
    expect(JSON.parse(text)).toMatchObject({
      last4: shown_last4(secret),
      previous_last4: shown_last4(e.secret),
    });
  });

  test("another nonprofit's endpoint is not_found and keeps its secret", async () => {
    const { mine, theirs } = await seed_two(test_db.current!);
    const other = await seed_endpoint(theirs.npo);
    const [before] = await db().select().from(endpoints);

    const res = await rotate(mine.key, other.endpoint.id);

    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("not_found");
    const [row] = await db().select().from(endpoints);
    expect(row.previous_secret_sealed).toBeNull();
    expect(row.secret_sealed).toBe(before.secret_sealed);
  });

  test("no key is a 401, a get is not_found", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    expect((await rotate(null, e.endpoint.id)).status).toBe(401);
    expect(
      (await call(loader, "GET", mine.key, { params: { id: e.endpoint.id } }))
        .status
    ).toBe(404);
  });
});

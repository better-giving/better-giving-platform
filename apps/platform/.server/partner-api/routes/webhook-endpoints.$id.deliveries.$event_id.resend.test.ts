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
const { loader, action } =
  await import("./webhook-endpoints.$id.deliveries.$event_id.resend");

const resend = (key: string | null, id: string, event_id: string) =>
  call(action, "POST", key, {
    path: `/${id}/deliveries/${event_id}/resend`,
    params: { id, event_id },
  });

describe("/api/partner/v1/webhook-endpoints/{id}/deliveries/{event_id}/resend", () => {
  test("queues an abandoned delivery again and answers 202 with it retrying", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    const ev = await insert_event(test_db.current!, mine.npo);
    await db().insert(deliveries).values({
      endpoint_id: e.endpoint.id,
      event_id: ev,
      event_type: "payment.settled",
      result: "abandoned",
      attempts: 8,
      last_status: 500,
    });

    const res = await resend(mine.key, e.endpoint.id, ev);

    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      event_id: ev,
      result: "retrying",
      attempts: 8,
      next_attempt_at: expect.any(String),
    });
    const [row] = await db().select().from(deliveries);
    expect(row).toMatchObject({ result: "retrying", attempts: 8 });
    expect(row.next_attempt_at).not.toBeNull();
  });

  test("a delivered event is queued again when asked", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    const ev = await insert_event(test_db.current!, mine.npo);
    await db().insert(deliveries).values({
      endpoint_id: e.endpoint.id,
      event_id: ev,
      event_type: "payment.settled",
      result: "delivered",
      attempts: 1,
      last_status: 204,
    });
    const res = await resend(mine.key, e.endpoint.id, ev);
    expect(res.status).toBe(202);
    expect((await res.json()).result).toBe("retrying");
  });

  test("an event past the 90 days kept is 410 retention_expired", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    const ev = await insert_event(test_db.current!, mine.npo, { age_days: 91 });
    const res = await resend(mine.key, e.endpoint.id, ev);
    expect(res.status).toBe(410);
    expect((await res.json()).code).toBe("retention_expired");
    expect(await db().select().from(deliveries)).toEqual([]);
  });

  test("an unknown event, another nonprofit's endpoint and another nonprofit's event are all not_found", async () => {
    const { mine, theirs } = await seed_two(test_db.current!);
    const my_ep = await seed_endpoint(mine.npo);
    const their_ep = await seed_endpoint(theirs.npo);
    const their_ev = await insert_event(test_db.current!, theirs.npo);
    const my_ev = await insert_event(test_db.current!, mine.npo);
    for (const [id, ev] of [
      [my_ep.endpoint.id, "evt_unknown"],
      [their_ep.endpoint.id, my_ev],
      [my_ep.endpoint.id, their_ev],
      ["not-a-uuid", my_ev],
    ]) {
      const res = await resend(mine.key, id, ev);
      expect([id, res.status]).toEqual([id, 404]);
    }
    expect(await db().select().from(deliveries)).toEqual([]);
  });

  test("an endpoint that is not enabled refuses a resend with a 400 and queues nothing", async () => {
    const { mine } = await seed_two(test_db.current!);
    const ev = await insert_event(test_db.current!, mine.npo);
    for (const state of ["paused", "disabled", "awaiting_test"] as const) {
      const e = await seed_endpoint(
        mine.npo,
        state,
        `https://${state.replace("_", "-")}.example.org/in`
      );
      const res = await resend(mine.key, e.endpoint.id, ev);
      expect([state, res.status]).toEqual([state, 400]);
      expect((await res.json()).code).toBe("invalid_request");
    }
    expect(await db().select().from(deliveries)).toEqual([]);
  });

  test("a delivery whose attempt is in flight is a 409 delivery_in_flight, and is left alone", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    const ev = await insert_event(test_db.current!, mine.npo);
    await db()
      .insert(deliveries)
      .values({
        endpoint_id: e.endpoint.id,
        event_id: ev,
        event_type: "payment.settled",
        result: "retrying",
        attempts: 2,
        last_status: 500,
        next_attempt_at: sql`now() + interval '30 seconds'`,
        claimed_until: sql`now() + interval '1 minute'`,
      });
    const before = await db().select().from(deliveries);

    const res = await resend(mine.key, e.endpoint.id, ev);

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("delivery_in_flight");
    expect(await db().select().from(deliveries)).toEqual(before);
  });

  test("an event of a type the endpoint does not take is a 400 naming the event", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    await db()
      .update(endpoints)
      .set({ event_types: ["payout.settled"] })
      .where(eq(endpoints.id, e.endpoint.id));
    const ev = await insert_event(test_db.current!, mine.npo);
    const res = await resend(mine.key, e.endpoint.id, ev);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ errors: [{ path: "event_id" }] });
    expect(await db().select().from(deliveries)).toEqual([]);
  });

  test("a logged test ping is not_found, and a delivery whose event was pruned is 410", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    await db()
      .insert(deliveries)
      .values([
        {
          endpoint_id: e.endpoint.id,
          event_id: "test_00000000-0000-4000-8000-000000000001",
          event_type: "test.ping",
          result: "delivered",
          attempts: 1,
        },
        {
          endpoint_id: e.endpoint.id,
          event_id: "evt_pruned",
          event_type: "payment.settled",
          result: "abandoned",
          attempts: 5,
        },
      ]);
    const ping = await resend(
      mine.key,
      e.endpoint.id,
      "test_00000000-0000-4000-8000-000000000001"
    );
    expect(ping.status).toBe(404);
    const pruned = await resend(mine.key, e.endpoint.id, "evt_pruned");
    expect(pruned.status).toBe(410);
    expect((await pruned.json()).code).toBe("retention_expired");
  });

  test("no key is a 401, a get is not_found", async () => {
    const { mine } = await seed_two(test_db.current!);
    const e = await seed_endpoint(mine.npo);
    expect((await resend(null, e.endpoint.id, "evt_x")).status).toBe(401);
    expect((await call(loader, "GET", mine.key, { params: {} })).status).toBe(
      404
    );
  });
});

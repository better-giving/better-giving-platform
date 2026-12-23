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
import type { DbOrTx } from "../pg/queries/helpers";
import { user } from "../pg/schema/auth";
import { npos } from "../pg/schema/npo";
import {
  partner_webhook_deliveries as deliveries,
  partner_webhook_endpoints as endpoints,
  partner_events,
  partner_keys,
  partner_tenants,
} from "../pg/schema/partner";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";

const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

const {
  backoff_s,
  deliver_event,
  RETRY_FOR_MS,
  sweep_events,
  SWEEP_BUDGET_MS,
} = await import("./deliver");
const { create_endpoint, pause_endpoint, resume_endpoint } =
  await import("./webhook-endpoints");
const { attempt_delivery, fan_out } = await import("./webhook-deliveries");
const { insert_event, seed_tenant } = await import("./webhook-test-utils");

import type { Transport } from "./webhook-send";

let t: TestDb;
const db = () => t.db as unknown as DbOrTx;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  report_error.mockReset();
  await t.db.delete(partner_events);
  await t.db.delete(endpoints);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(npos);
  await t.db.delete(user);
});

let n = 0;
const tenant = () => seed_tenant(t, ++n);

const enabled = async (
  npo: number,
  host = "hooks.example.org",
  types?: string[]
) => {
  const r = await create_endpoint(db(), {
    npo_id: npo,
    url: `https://${host}/in`,
    types,
  });
  if (!r.ok) throw new Error("create failed");
  await t.db
    .update(endpoints)
    .set({ state: "enabled", created_at: sql`now() - interval '120 days'` })
    .where(eq(endpoints.id, r.endpoint.id));
  return r.endpoint.id;
};

type Call = { url: string; id: string; ts: string };
/** answers by host; every call is recorded in order */
const by_host = (answers: Record<string, number | Error>) => {
  const calls: Call[] = [];
  const transport: Transport = async (req) => {
    const host = new URL(req.url).host;
    calls.push({
      url: req.url,
      id: req.headers["webhook-id"],
      ts: req.headers["webhook-timestamp"],
    });
    const a = answers[host] ?? 204;
    if (a instanceof Error) throw a;
    return { status: a, reason: null, excerpt: "" };
  };
  return { transport, calls };
};

const rows_of = (endpoint_id: string) =>
  t.db.select().from(deliveries).where(eq(deliveries.endpoint_id, endpoint_id));

describe("deliver_event", () => {
  test("pushes the event to every enabled endpoint that takes its type, each with its own delivery row", async () => {
    const npo = await tenant();
    const a = await enabled(npo, "a.example.org");
    const b = await enabled(npo, "b.example.org");
    const other = await enabled(npo, "c.example.org", ["payout.settled"]);
    const ev = await insert_event(t, npo);
    const { transport, calls } = by_host({});

    expect(await deliver_event(db(), ev, { transport })).toBe("delivered");

    expect(calls.map((c) => new URL(c.url).host).sort()).toEqual([
      "a.example.org",
      "b.example.org",
    ]);
    expect((await rows_of(a))[0]).toMatchObject({ result: "delivered" });
    expect((await rows_of(b))[0]).toMatchObject({ result: "delivered" });
    expect(await rows_of(other)).toEqual([]);
  });

  test("one endpoint failing never delays or fails another's delivery of the same event", async () => {
    const npo = await tenant();
    const down = await enabled(npo, "down.example.org");
    const up = await enabled(npo, "up.example.org");
    const ev = await insert_event(t, npo);
    const { transport } = by_host({ "down.example.org": 500 });

    expect(await deliver_event(db(), ev, { transport })).toBe("failed");

    expect((await rows_of(down))[0]).toMatchObject({
      result: "retrying",
      attempts: 1,
      last_status: 500,
    });
    expect((await rows_of(up))[0]).toMatchObject({
      result: "delivered",
      attempts: 1,
    });
  });

  test("two endpoints are attempted together, so a slow one holds up no other", async () => {
    const npo = await tenant();
    await enabled(npo, "slow.example.org");
    await enabled(npo, "fast.example.org");
    const ev = await insert_event(t, npo);
    let started = 0;
    let both!: () => void;
    const both_started = new Promise<void>((r) => {
      both = r;
    });
    const transport: Transport = async () => {
      started += 1;
      if (started === 2) both();
      // a sequential sender never gets here with the second one started
      await Promise.race([
        both_started,
        new Promise<void>((_, no) =>
          setTimeout(
            () => no(new Error("the other attempt never started")),
            1500
          )
        ),
      ]);
      return { status: 204, reason: null, excerpt: "" };
    };

    expect(await deliver_event(db(), ev, { transport })).toBe("delivered");

    expect(started).toBe(2);
  });

  test("a paused or not-yet-tested endpoint is sent nothing, and a tenant with none gets no push and can still pull", async () => {
    const npo = await tenant();
    const paused = await enabled(npo, "p.example.org");
    await pause_endpoint(db(), npo, paused);
    const waiting = await create_endpoint(db(), {
      npo_id: npo,
      url: "https://w.example.org/in",
    });
    if (!waiting.ok) throw new Error("create failed");
    const ev = await insert_event(t, npo);
    const { transport, calls } = by_host({});

    expect(await deliver_event(db(), ev, { transport })).toBe("no_endpoint");

    expect(calls).toEqual([]);
    expect(await t.db.select().from(deliveries)).toEqual([]);
    expect(await t.db.select().from(partner_events)).toHaveLength(1);
  });

  test("delivered once: a second push of the same event sends nothing", async () => {
    const npo = await tenant();
    await enabled(npo);
    const ev = await insert_event(t, npo);
    const { transport, calls } = by_host({});
    await deliver_event(db(), ev, { transport });
    expect(await deliver_event(db(), ev, { transport })).toBe("skipped");
    expect(calls).toHaveLength(1);
  });

  test("what is due is the database's clock, not the host's", async () => {
    const npo = await tenant();
    await enabled(npo);
    const ev = await insert_event(t, npo);
    const { transport } = by_host({});
    expect(
      await deliver_event(db(), ev, {
        transport,
        now: () => Date.now() - 3600_000,
      })
    ).toBe("delivered");
  });
});

describe("sweep_events", () => {
  test("retries any answer outside 2xx with a fresh signature until it is a 2xx, never before the backoff", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await insert_event(t, npo);
    const answers = [500, 409, 401, 302, 204];
    const calls: string[] = [];
    const transport: Transport = async (req) => {
      calls.push(req.headers["webhook-timestamp"]);
      return { status: answers.shift()!, reason: null, excerpt: "" };
    };
    let now = Date.now();
    const clock = () => now;

    for (let i = 0; i < 5; i++) {
      expect((await sweep_events(db(), { transport, now: clock })).tried).toBe(
        1
      );
      // before the backoff has passed nothing is tried
      expect((await sweep_events(db(), { transport, now: clock })).tried).toBe(
        0
      );
      now += 3_700_000;
      await t.db
        .update(deliveries)
        .set({ next_attempt_at: sql`now() - interval '1 second'` })
        .where(eq(deliveries.result, "retrying"));
    }

    const [row] = await rows_of(ep);
    expect(row).toMatchObject({ result: "delivered", attempts: 5 });
    expect(new Set(calls).size).toBe(5);
    expect(backoff_s(1)).toBe(30);
  });

  test("an event whose push message was lost is queued by the sweep", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const ev = await insert_event(t, npo);
    const { transport, calls } = by_host({});

    expect((await sweep_events(db(), { transport })).tried).toBe(1);

    expect(calls.map((c) => c.id)).toEqual([ev]);
    expect((await rows_of(ep))[0].result).toBe("delivered");
  });

  test("a failing endpoint is tried once per sweep and another endpoint of the same tenant still gets its own", async () => {
    const npo = await tenant();
    const down = await enabled(npo, "down.example.org");
    const up = await enabled(npo, "up.example.org");
    for (let i = 0; i < 3; i++) await insert_event(t, npo);
    const { transport, calls } = by_host({
      "down.example.org": new Error("timeout"),
    });

    const r = await sweep_events(db(), { transport });

    const hosts = calls.map((c) => new URL(c.url).host);
    expect(hosts.filter((h) => h === "down.example.org")).toHaveLength(1);
    expect(hosts.filter((h) => h === "up.example.org")).toHaveLength(3);
    expect(r.tried).toBe(4);
    expect((await rows_of(down)).map((d) => d.attempts).sort()).toEqual([
      0, 0, 1,
    ]);
    expect((await rows_of(up)).map((d) => d.result)).toEqual([
      "delivered",
      "delivered",
      "delivered",
    ]);
  });

  test("a down endpoint's backlog past the scan cannot hide another endpoint's retry", async () => {
    const npo = await tenant();
    const down = await enabled(npo, "down.example.org");
    const up = await enabled(npo, "up.example.org");
    const old = await insert_event(t, npo);
    await t.db.insert(deliveries).values(
      Array.from({ length: 600 }, (_, i) => ({
        endpoint_id: down,
        event_id: `evt_bulk_${i}`,
        event_type: "payment.settled",
        result: "retrying" as const,
        next_attempt_at: sql`now() - make_interval(secs => ${5000 + i})`,
      }))
    );
    await t.db.insert(deliveries).values({
      endpoint_id: up,
      event_id: old,
      event_type: "payment.settled",
      result: "retrying",
      next_attempt_at: sql`now() - interval '10 seconds'`,
    });
    const { transport } = by_host({ "down.example.org": 503 });

    await sweep_events(db(), { transport });

    expect((await rows_of(up))[0].result).toBe("delivered");
  });

  test("a resumed endpoint is sent what it missed oldest first, and never what was delivered", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await pause_endpoint(db(), npo, ep);
    const first = await insert_event(t, npo);
    const second = await insert_event(t, npo);
    const third = await insert_event(t, npo);
    const aged = await insert_event(t, npo, { age_days: 100 });
    const already = await insert_event(t, npo);
    await t.db.insert(deliveries).values({
      endpoint_id: ep,
      event_id: already,
      event_type: "payment.settled",
      result: "delivered",
      attempts: 1,
    });
    const { transport, calls } = by_host({});

    // paused: the sweep sends nothing
    expect((await sweep_events(db(), { transport })).tried).toBe(0);
    await resume_endpoint(db(), npo, ep);
    await sweep_events(db(), { transport });

    // `already` was inserted last but is only a delivered row: not re-sent.
    // the missed ones go out in the order they were written
    expect(calls.map((c) => c.id)).toEqual([first, second, third]);
    expect(calls.map((c) => c.id)).not.toContain(aged);
    expect(calls.map((c) => c.id)).not.toContain(already);
  });

  test("a resumed backlog goes by seq, not by the order its rows were written", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await pause_endpoint(db(), npo, ep);
    for (const seq of [3, 1, 2]) {
      await t.db.insert(partner_events).values({
        id: `evt_seq_${seq}`,
        npo_id: npo,
        seq,
        type: "payment.settled",
        dedupe_key: `s${seq}`,
        data: {},
        // the opposite order to `seq`, as when commit order and clock disagree
        created_at: new Date(Date.now() - 60_000 - seq * 1000).toISOString(),
      });
    }
    await resume_endpoint(db(), npo, ep);
    const { transport, calls } = by_host({});

    await sweep_events(db(), { transport });

    expect(calls.map((c) => c.id)).toEqual([
      "evt_seq_1",
      "evt_seq_2",
      "evt_seq_3",
    ]);
  });

  test("deliveries of a dropped type cannot take the slots of the types still taken", async () => {
    const npo = await tenant();
    const ep = await enabled(npo, "hooks.example.org", ["payment.settled"]);
    const dropped = Array.from({ length: 12 }, (_, i) => ({
      endpoint_id: ep,
      event_id: `evt_dropped_${i}`,
      event_type: "payout.settled",
      result: "retrying" as const,
      next_attempt_at: sql`now() - make_interval(secs => ${9000 + i})`,
    }));
    await t.db.insert(deliveries).values(dropped);
    const ev = await insert_event(t, npo);
    const { transport, calls } = by_host({});

    await sweep_events(db(), { transport });

    expect(calls.map((c) => c.id)).toEqual([ev]);
  });

  test("an unexpected error in one delivery is reported and stops no other, in a sweep or a push", async () => {
    const npo = await tenant();
    const bad = await enabled(npo, "bad.example.org");
    const good = await enabled(npo, "good.example.org");
    // a secret that cannot be unsealed throws inside the attempt
    await t.db
      .update(endpoints)
      .set({ secret_sealed: "not-a-sealed-secret" })
      .where(eq(endpoints.id, bad));
    for (let i = 0; i < 3; i++) await insert_event(t, npo);
    const { transport, calls } = by_host({});

    const r = await sweep_events(db(), { transport });

    // the failing endpoint is tried once, the good one for all three events
    expect(r.tried).toBe(4);
    expect(calls.every((c) => c.url.includes("good.example.org"))).toBe(true);
    expect(calls).toHaveLength(3);
    expect((await rows_of(good)).map((d) => d.result)).toEqual([
      "delivered",
      "delivered",
      "delivered",
    ]);
    expect(report_error).toHaveBeenCalledTimes(1);
    expect(report_error.mock.calls[0][1]).toMatchObject({
      where: "partner-webhook",
    });

    // and the push path: one throw does not end the Promise.all
    const ev = await insert_event(t, npo);
    expect(await deliver_event(db(), ev, { transport })).toBe("failed");
    expect((await rows_of(good)).find((d) => d.event_id === ev)?.result).toBe(
      "delivered"
    );
  });

  test("a transport that throws is a failed attempt, and a database error on one delivery stops no other", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const a = await insert_event(t, npo);
    const b = await insert_event(t, npo);
    await deliver_event(db(), a, {
      transport: async () => {
        throw new TypeError("boom");
      },
    });
    expect((await rows_of(ep)).find((d) => d.event_id === a)).toMatchObject({
      result: "retrying",
      attempts: 1,
      last_status: null,
    });

    // a database that fails for the first delivery's event read only
    await fan_out(db(), b);
    const ids = (await rows_of(ep)).map((d) => d.id);
    let armed = true;
    const flaky = new Proxy(t.db, {
      get(target, prop, receiver) {
        if (prop === "select" && armed) {
          armed = false;
          return () => {
            throw new Error("connection terminated");
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as unknown as DbOrTx;
    await t.db
      .update(deliveries)
      .set({ next_attempt_at: sql`now() - interval '1 second'` });
    const { transport } = by_host({});

    const results = await Promise.all(
      ids.map((id) => attempt_delivery(flaky, id, { transport }))
    );

    expect(results.filter((x) => x === "failed")).toHaveLength(1);
    expect(results.filter((x) => x === "delivered")).toHaveLength(1);
    expect(report_error).toHaveBeenCalled();
  });

  test("backoff doubles from 30 seconds and stops at an hour", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 14].map(backoff_s)).toEqual([
      30, 60, 120, 240, 480, 960, 1920, 3600, 3600, 3600,
    ]);
  });

  test("a paused endpoint's retries stop, and start again on resume", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await insert_event(t, npo);
    const { transport, calls } = by_host({ "hooks.example.org": 500 });
    await sweep_events(db(), { transport });
    expect(calls).toHaveLength(1);

    await pause_endpoint(db(), npo, ep);
    await t.db
      .update(deliveries)
      .set({ next_attempt_at: sql`now() - interval '1 second'` });
    expect((await sweep_events(db(), { transport })).tried).toBe(0);
    expect(calls).toHaveLength(1);

    await resume_endpoint(db(), npo, ep);
    await sweep_events(db(), { transport });
    expect(calls).toHaveLength(2);
  });

  test("drops events past 90 days, delivered or not, before it sends, and only those", async () => {
    const npo = await tenant();
    await enabled(npo);
    await insert_event(t, npo, { id: "evt_aged", age_days: 91 });
    await insert_event(t, npo, { id: "evt_recent" });
    const kept_at_send: string[][] = [];
    const transport: Transport = async () => {
      kept_at_send.push(
        (await t.db.select().from(partner_events)).map((e) => e.id)
      );
      return { status: 204, reason: null, excerpt: "" };
    };

    await sweep_events(db(), { transport });

    expect(kept_at_send).toEqual([["evt_recent"]]);
  });

  test("gives up past 72 hours with an alert, even behind an endpoint that is down; an attempt in flight is not given up on", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const leased = await insert_event(t, npo);
    const idle = await insert_event(t, npo);
    // the leased one is due but an attempt on it is in flight
    for (const [id, lease] of [
      [leased, "now() - interval '1 second'"],
      [idle, "now() - interval '1 second'"],
    ] as const) {
      await t.db.insert(deliveries).values({
        endpoint_id: ep,
        event_id: id,
        event_type: "payment.settled",
        result: "retrying",
        created_at: new Date(
          Date.now() - RETRY_FOR_MS - 3600_000
        ).toISOString(),
        next_attempt_at: sql.raw(lease),
        claimed_until:
          id === leased ? sql`now() + interval '100 seconds'` : null,
      });
    }
    const { transport, calls } = by_host({ "hooks.example.org": 500 });

    await sweep_events(db(), { transport });

    const by = Object.fromEntries(
      (await rows_of(ep)).map((d) => [d.event_id, d.result])
    );
    expect(by[idle]).toBe("abandoned");
    expect(by[leased]).toBe("retrying");
    expect(calls).toEqual([]);
    expect(report_error).toHaveBeenCalledTimes(1);
  });

  test("stops starting attempts once its time budget is spent, and leaves the rest due", async () => {
    const npo = await tenant();
    await enabled(npo, "a.example.org");
    await enabled(npo, "b.example.org");
    await enabled(npo, "c.example.org");
    await insert_event(t, npo);
    let now = Date.now();
    const calls: string[] = [];
    const transport: Transport = async (req) => {
      calls.push(new URL(req.url).host);
      now += SWEEP_BUDGET_MS;
      return { status: 204, reason: null, excerpt: "" };
    };

    const r = await sweep_events(db(), { transport, now: () => now });

    expect(r.tried).toBe(1);
    expect(calls).toHaveLength(1);
    const left = await t.db
      .select()
      .from(deliveries)
      .where(eq(deliveries.result, "retrying"));
    expect(left).toHaveLength(2);
  });

  test("a refused address or a redirect is a failed delivery like any other", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await insert_event(t, npo);
    const transport: Transport = async () => ({
      status: 301,
      reason: null,
      excerpt: "",
    });
    await sweep_events(db(), { transport });
    expect((await rows_of(ep))[0]).toMatchObject({
      result: "retrying",
      last_status: 301,
    });
  });
});

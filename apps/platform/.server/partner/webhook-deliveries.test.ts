import { and, eq, sql } from "drizzle-orm";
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
import { hosted_sites } from "../pg/schema/hosted-sites";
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
vi.mock("#/errors/report", () => ({ report_error }));
vi.mock("node:dns", async (orig) => {
  const real = await orig<typeof import("node:dns")>();
  return {
    ...real,
    resolve4: (
      _host: string,
      cb: (err: NodeJS.ErrnoException | null, addresses: string[]) => void
    ) => cb(null, ["93.184.216.34"]),
    resolve6: (
      _host: string,
      cb: (err: NodeJS.ErrnoException | null, addresses: string[]) => void
    ) => cb(null, []),
  };
});

const {
  attempt_delivery,
  backoff_s,
  expire,
  fan_out,
  fan_out_missing,
  list_deliveries,
  queue_initial_delivery,
  resend_delivery,
  RETRY_FOR_MS,
  send_test,
} = await import("./webhook-deliveries");
const { create_endpoint, load, rotate_endpoint, secrets_of, update_endpoint } =
  await import("./webhook-endpoints");
const { sign } = await import("./webhook-send");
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
  await t.db.delete(hosted_sites);
  await t.db.delete(partner_events);
  await t.db.delete(endpoints);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(npos);
  await t.db.delete(user);
});

let n = 0;
const tenant = () => seed_tenant(t, ++n);

/** an enabled endpoint, made 120 days ago */
const enabled = async (npo: number, url = "https://hooks.example.org/in") => {
  const r = await create_endpoint(db(), { npo_id: npo, url });
  if (!r.ok) throw new Error("create failed");
  await t.db
    .update(endpoints)
    .set({ state: "enabled", created_at: sql`now() - interval '120 days'` })
    .where(eq(endpoints.id, r.endpoint.id));
  return { id: r.endpoint.id, secret: r.secret };
};

const answering = (...statuses: (number | Error)[]): Transport => {
  const queue = [...statuses];
  return vi.fn(async () => {
    const s = queue.length > 1 ? queue.shift()! : queue[0];
    if (s instanceof Error) throw s;
    return { status: s, reason: null, excerpt: "" };
  });
};

const queued = async (endpoint_id: string, event_id: string) => {
  await fan_out(db(), event_id);
  const [row] = await t.db
    .select()
    .from(deliveries)
    .where(
      and(
        eq(deliveries.endpoint_id, endpoint_id),
        eq(deliveries.event_id, event_id)
      )
    );
  return row;
};

const rows_for = (endpoint_id: string) =>
  t.db
    .select()
    .from(deliveries)
    .where(eq(deliveries.endpoint_id, endpoint_id))
    .orderBy(deliveries.event_id);

const delivery = async (id: string) =>
  (await t.db.select().from(deliveries).where(eq(deliveries.id, id)))[0];
const endpoint = async (id: string) =>
  (await t.db.select().from(endpoints).where(eq(endpoints.id, id)))[0];

const make_due = (id: string) =>
  t.db
    .update(deliveries)
    .set({ next_attempt_at: sql`now() - interval '1 second'` })
    .where(eq(deliveries.id, id));

describe("attempt_delivery", () => {
  test("posts the envelope signed with the endpoint's own secret, and a 204 ends it", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const ev = await insert_event(t, npo);
    const d = await queued(ep.id, ev);
    const transport = answering(204);

    expect(await attempt_delivery(db(), d.id, { transport })).toBe("delivered");

    const req = (transport as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(req.url).toBe("https://hooks.example.org/in");
    expect(req.headers["webhook-id"]).toBe(ev);
    expect(JSON.parse(req.body)).toMatchObject({
      id: ev,
      type: "payment.settled",
    });
    expect(req.headers["webhook-signature"]).toBe(
      sign([ep.secret], ev, Number(req.headers["webhook-timestamp"]), req.body)
    );
    expect(await delivery(d.id)).toMatchObject({
      result: "delivered",
      attempts: 1,
      last_status: 204,
      next_attempt_at: null,
    });
    // delivered once: a second go sends nothing
    expect(await attempt_delivery(db(), d.id, { transport })).toBe("skipped");
    expect(transport).toHaveBeenCalledTimes(1);
  });

  test("any 2xx answer is delivery, and the real status is recorded", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    for (const status of [200, 201, 202, 204, 299]) {
      const ev = await insert_event(t, npo);
      await fan_out(db(), ev);
      const [d] = await t.db
        .select()
        .from(deliveries)
        .where(eq(deliveries.event_id, ev));
      expect(
        await attempt_delivery(db(), d.id, { transport: answering(status) })
      ).toBe("delivered");
      expect(await delivery(d.id)).toMatchObject({
        result: "delivered",
        attempts: 1,
        last_status: status,
        next_attempt_at: null,
      });
    }
    expect(await endpoint(ep.id)).toMatchObject({
      consecutive_failures: 0,
      state: "enabled",
    });
  });

  test("a status outside 2xx is a failure retried with backoff: 199, a redirect, 400, 409 and 500", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    for (const status of [199, 301, 400, 409, 500]) {
      const ev = await insert_event(t, npo);
      await fan_out(db(), ev);
      const [d] = await t.db
        .select()
        .from(deliveries)
        .where(eq(deliveries.event_id, ev));
      expect(
        await attempt_delivery(db(), d.id, { transport: answering(status) })
      ).toBe("failed");
      expect(await delivery(d.id)).toMatchObject({
        result: "retrying",
        attempts: 1,
        last_status: status,
      });
      const [{ wait }] = (
        await t.db.execute(
          sql`select extract(epoch from (next_attempt_at - now())) as wait from partner_webhook_deliveries where id = ${d.id}`
        )
      ).rows as { wait: number }[];
      expect(Number(wait)).toBeGreaterThan(backoff_s(1) - 5);
      expect(Number(wait)).toBeLessThanOrEqual(backoff_s(1));
    }
    // five failures in one burst are one counted failure
    expect((await endpoint(ep.id)).consecutive_failures).toBe(1);
  });

  test("an attempt in flight is claimed: a second arriving meanwhile sends nothing", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const d = await queued(ep.id, await insert_event(t, npo));
    const inner = answering(204);
    const seen: string[] = [];
    const transport: Transport = async () => {
      seen.push(await attempt_delivery(db(), d.id, { transport: inner }));
      return { status: 204, reason: null, excerpt: "" };
    };

    expect(await attempt_delivery(db(), d.id, { transport })).toBe("delivered");
    expect(seen).toEqual(["skipped"]);
    expect(inner).not.toHaveBeenCalled();
  });

  test("a claim whose attempt never recorded is retaken once its lease lapses", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const d = await queued(ep.id, await insert_event(t, npo));
    await t.db
      .update(deliveries)
      .set({ claimed_until: sql`now() + interval '100 seconds'` })
      .where(eq(deliveries.id, d.id));
    const transport = answering(204);

    expect(await attempt_delivery(db(), d.id, { transport })).toBe("skipped");
    await t.db
      .update(deliveries)
      .set({ claimed_until: sql`now() - interval '1 second'` })
      .where(eq(deliveries.id, d.id));
    expect(await attempt_delivery(db(), d.id, { transport })).toBe("delivered");
  });

  test("gives up 72 hours after the delivery began, with an alert", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const d = await queued(ep.id, await insert_event(t, npo));
    await t.db
      .update(deliveries)
      .set({
        created_at: new Date(Date.now() - RETRY_FOR_MS - 60_000).toISOString(),
      })
      .where(eq(deliveries.id, d.id));
    const transport = answering(204);

    expect(await attempt_delivery(db(), d.id, { transport })).toBe("abandoned");
    expect(transport).not.toHaveBeenCalled();
    expect(report_error).toHaveBeenCalledTimes(1);
    expect(await delivery(d.id)).toMatchObject({
      result: "abandoned",
      next_attempt_at: null,
    });
  });

  test("sends nothing to a paused, disabled or awaiting endpoint, and stops its retries", async () => {
    const npo = await tenant();
    for (const state of ["paused", "disabled", "awaiting_test"] as const) {
      const ep = await enabled(
        npo,
        `https://${state.replace("_", "-")}.example.org/in`
      );
      const d = await queued(ep.id, await insert_event(t, npo));
      await t.db
        .update(endpoints)
        .set({ state })
        .where(eq(endpoints.id, ep.id));
      const transport = answering(204);
      expect(await attempt_delivery(db(), d.id, { transport })).toBe("skipped");
      expect(transport).not.toHaveBeenCalled();
      await t.db.delete(endpoints).where(eq(endpoints.id, ep.id));
    }
  });

  test("a type the endpoint no longer takes is not sent, and its failures count for nothing", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const d = await queued(ep.id, await insert_event(t, npo));
    await t.db
      .update(endpoints)
      .set({ event_types: ["payout.settled"] })
      .where(eq(endpoints.id, ep.id));
    const transport = answering(500);

    expect(await attempt_delivery(db(), d.id, { transport })).toBe("skipped");
    expect(transport).not.toHaveBeenCalled();
    expect((await endpoint(ep.id)).consecutive_failures).toBe(0);
  });

  test("sends a User-Agent a firewall can allow", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const d = await queued(ep.id, await insert_event(t, npo));
    const transport = answering(204);
    await attempt_delivery(db(), d.id, { transport });
    const req = (transport as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(req.headers["user-agent"]).toMatch(/^BetterGiving-Webhooks\//);
  });

  test("a type dropped while its attempt is in flight ends the retries when the attempt ends", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const d = await queued(ep.id, await insert_event(t, npo));
    const transport: Transport = async () => {
      // the partner narrows the endpoint's types while this attempt is out;
      // the narrowing leaves the claimed row alone
      await update_endpoint(db(), npo, ep.id, { types: ["payout.settled"] });
      expect(await delivery(d.id)).toMatchObject({ result: "retrying" });
      return { status: 500, reason: null, excerpt: "" };
    };

    expect(await attempt_delivery(db(), d.id, { transport })).toBe("failed");

    expect(await delivery(d.id)).toMatchObject({
      result: "abandoned",
      attempts: 1,
      last_status: 500,
      next_attempt_at: null,
      claimed_until: null,
    });
    // so no 72-hour give-up alert follows for it
    await t.db
      .update(deliveries)
      .set({
        created_at: new Date(
          Date.now() - RETRY_FOR_MS - 3600_000
        ).toISOString(),
        // due, so that expiry looks at it and would alert if it did not skip the closed row
        next_attempt_at: sql`now() - interval '1 second'`,
      })
      .where(eq(deliveries.id, d.id));
    await expire(db());
    expect(report_error).not.toHaveBeenCalled();
  });

  test("a type and url changed together between the claim and the send close the delivery, not leave it retrying", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const d = await queued(ep.id, await insert_event(t, npo));
    // the endpoint changes just before the attempt reads it (its second select)
    let selects = 0;
    const racing = new Proxy(t.db, {
      get(target, prop, receiver) {
        const real = Reflect.get(target, prop, receiver);
        if (prop !== "select") return real;
        return (...args: unknown[]) => {
          selects += 1;
          const builder = (real as (...a: unknown[]) => any).apply(
            target,
            args
          );
          if (selects !== 2) return builder;
          return {
            from: (...from_args: unknown[]) => ({
              where: async (...where_args: unknown[]) => {
                await update_endpoint(db(), npo, ep.id, {
                  url: "https://moved.example.org/in",
                });
                await t.db
                  .update(endpoints)
                  .set({ event_types: ["payout.settled"] })
                  .where(eq(endpoints.id, ep.id));
                return builder.from(...from_args).where(...where_args);
              },
            }),
          };
        };
      },
    }) as unknown as DbOrTx;
    const transport = answering(204);

    expect(await attempt_delivery(racing, d.id, { transport })).toBe("skipped");

    expect(transport).not.toHaveBeenCalled();
    expect(await delivery(d.id)).toMatchObject({
      result: "abandoned",
      next_attempt_at: null,
      claimed_until: null,
    });
  });

  test("a type still taken keeps its retry when the attempt fails", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const d = await queued(ep.id, await insert_event(t, npo));
    await attempt_delivery(db(), d.id, { transport: answering(500) });
    const row = await delivery(d.id);
    expect(row).toMatchObject({ result: "retrying", claimed_until: null });
    expect(row.next_attempt_at).not.toBeNull();
  });

  test("an event older than the endpoint is not queued for it, a newer one is", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await t.db
      .update(endpoints)
      .set({ created_at: sql`now() - interval '30 seconds'` })
      .where(eq(endpoints.id, ep.id));
    const before = await insert_event(t, npo); // written a minute ago
    const after = await insert_event(t, npo);
    await t.db
      .update(partner_events)
      .set({ created_at: sql`now()` })
      .where(eq(partner_events.id, after));

    await fan_out(db(), before);
    await fan_out(db(), after);

    expect((await rows_for(ep.id)).map((r) => r.event_id)).toEqual([after]);
  });

  test("the sweep's catch-up skips events that already have a delivery, whatever its state", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const done = await insert_event(t, npo);
    const gave_up = await insert_event(t, npo);
    const fresh = await insert_event(t, npo);
    await t.db.insert(deliveries).values([
      {
        endpoint_id: ep.id,
        event_id: done,
        event_type: "payment.settled",
        result: "delivered",
        attempts: 3,
        last_status: 204,
      },
      {
        endpoint_id: ep.id,
        event_id: gave_up,
        event_type: "payment.settled",
        result: "abandoned",
        attempts: 20,
        last_status: 500,
      },
    ]);
    const before = await rows_for(ep.id);

    await fan_out_missing(db());

    const after = await rows_for(ep.id);
    expect(after.map((r) => r.event_id).sort()).toEqual(
      [done, gave_up, fresh].sort()
    );
    // the existing two are exactly as they were
    for (const r of before) {
      expect(after.find((a) => a.id === r.id)).toEqual(r);
    }
    expect(after.find((a) => a.event_id === fresh)).toMatchObject({
      result: "retrying",
      attempts: 0,
    });
  });

  test("a delivery whose event was pruned is closed, not retried forever", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const ev = await insert_event(t, npo);
    const d = await queued(ep.id, ev);
    await t.db.delete(partner_events).where(eq(partner_events.id, ev));
    expect(
      await attempt_delivery(db(), d.id, { transport: answering(204) })
    ).toBe("abandoned");
    expect(await delivery(d.id)).toMatchObject({
      result: "abandoned",
      next_attempt_at: null,
    });
    expect(
      await attempt_delivery(db(), d.id, { transport: answering(204) })
    ).toBe("skipped");
  });

  test("a passing test on an endpoint still enabled clears its failure count", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await t.db
      .update(endpoints)
      .set({ consecutive_failures: 13 })
      .where(eq(endpoints.id, ep.id));
    const r = await send_test(db(), npo, ep.id, { transport: answering(204) });
    expect(r?.endpoint).toMatchObject({
      state: "enabled",
      consecutive_failures: 0,
    });
  });

  test("signs with both secrets inside a rotation's overlap, and with the new one alone after it", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const r = await rotate_endpoint(db(), npo, ep.id);
    if (!r.ok) throw new Error("rotate failed");
    const ev = await insert_event(t, npo);
    const d = await queued(ep.id, ev);
    const transport = answering(204);

    await attempt_delivery(db(), d.id, { transport });

    const req = (transport as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const ts = Number(req.headers["webhook-timestamp"]);
    expect(req.headers["webhook-signature"]).toBe(
      sign([r.secret, ep.secret], ev, ts, req.body)
    );
    expect(req.headers["webhook-signature"].split(" ")).toHaveLength(2);

    await t.db
      .update(endpoints)
      .set({ previous_secret_until: sql`now() - interval '1 second'` })
      .where(eq(endpoints.id, ep.id));
    await t.db
      .update(deliveries)
      .set({ result: "retrying", next_attempt_at: sql`now()` })
      .where(eq(deliveries.id, d.id));
    const after = answering(204);
    await attempt_delivery(db(), d.id, { transport: after });
    const req2 = (after as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(req2.headers["webhook-signature"].split(" ")).toHaveLength(1);
    expect(req2.headers["webhook-signature"]).toBe(
      sign([r.secret], ev, Number(req2.headers["webhook-timestamp"]), req2.body)
    );
  });
});

describe("disabling", () => {
  /** `times` failures a minute apart: each is counted, as separate rounds are */
  const fail_n = async (ep: string, npo: number, times: number) => {
    const transport = answering(500);
    for (let i = 0; i < times; i++) {
      const d = await queued(ep, await insert_event(t, npo));
      await attempt_delivery(db(), d.id, { transport });
      await t.db.delete(deliveries).where(eq(deliveries.id, d.id));
      // the next failure is a minute later than this one
      await t.db
        .update(endpoints)
        .set({ last_failure_at: sql`now() - interval '2 minutes'` })
        .where(eq(endpoints.id, ep));
    }
  };

  test("a burst of 50 failed deliveries in one round counts as one failure", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const transport = answering(503);
    const ids: string[] = [];
    for (let i = 0; i < 50; i++) {
      ids.push((await queued(ep.id, await insert_event(t, npo))).id);
    }

    for (const id of ids) await attempt_delivery(db(), id, { transport });

    expect(await endpoint(ep.id)).toMatchObject({
      state: "enabled",
      consecutive_failures: 1,
      last_failure_status: 503,
    });
    expect((await endpoint(ep.id)).last_failure_at).not.toBeNull();
    expect(report_error).not.toHaveBeenCalled();
    // every one of them was still retried
    expect(
      (await t.db.select().from(deliveries)).every(
        (d) => d.result === "retrying" && d.attempts === 1
      )
    ).toBe(true);
  });

  test("14 failures a minute apart disable it, and a burst after the 13th still counts once", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await fail_n(ep.id, npo, 13);
    expect((await endpoint(ep.id)).consecutive_failures).toBe(13);
    expect((await endpoint(ep.id)).state).toBe("enabled");
    await fail_n(ep.id, npo, 1);
    expect(await endpoint(ep.id)).toMatchObject({
      state: "disabled",
      consecutive_failures: 14,
    });
    expect(report_error).toHaveBeenCalledTimes(1);
  });

  test("failures a few seconds apart count once, the next minute's counts again", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const transport = answering(500);
    const one = await queued(ep.id, await insert_event(t, npo));
    await attempt_delivery(db(), one.id, { transport });
    const two = await queued(ep.id, await insert_event(t, npo));
    await attempt_delivery(db(), two.id, { transport: answering(503) });
    // not counted, so neither the count nor the time and status beside it move
    expect(await endpoint(ep.id)).toMatchObject({
      consecutive_failures: 1,
      last_failure_status: 500,
    });

    await t.db
      .update(endpoints)
      .set({ last_failure_at: sql`now() - interval '61 seconds'` })
      .where(eq(endpoints.id, ep.id));
    await make_due(two.id);
    await attempt_delivery(db(), two.id, { transport: answering(503) });
    expect(await endpoint(ep.id)).toMatchObject({
      consecutive_failures: 2,
      last_failure_status: 503,
    });
  });

  test("a success resets the count", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await fail_n(ep.id, npo, 5);
    expect((await endpoint(ep.id)).consecutive_failures).toBe(5);
    const d = await queued(ep.id, await insert_event(t, npo));
    await attempt_delivery(db(), d.id, { transport: answering(200) });
    expect((await endpoint(ep.id)).consecutive_failures).toBe(0);
  });

  test("13 failures in a row leave it enabled; the 14th disables it and reports once", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);

    await fail_n(ep.id, npo, 13);
    expect(await endpoint(ep.id)).toMatchObject({
      state: "enabled",
      consecutive_failures: 13,
      last_failure_status: 500,
    });
    expect(report_error).not.toHaveBeenCalled();

    await fail_n(ep.id, npo, 1);
    expect(await endpoint(ep.id)).toMatchObject({
      state: "disabled",
      consecutive_failures: 14,
    });
    expect(report_error).toHaveBeenCalledTimes(1);
    expect(report_error.mock.calls[0][1]).toMatchObject({
      endpoint_id: ep.id,
      npo_id: npo,
    });
  });

  test("two failures racing at the 13th report the disable once", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await fail_n(ep.id, npo, 12);
    await t.db
      .update(endpoints)
      .set({ consecutive_failures: 13 })
      .where(eq(endpoints.id, ep.id));
    const a = await queued(ep.id, await insert_event(t, npo));
    const b = await queued(ep.id, await insert_event(t, npo));
    const transport = answering(500);

    await Promise.all([
      attempt_delivery(db(), a.id, { transport }),
      attempt_delivery(db(), b.id, { transport }),
    ]);

    expect((await endpoint(ep.id)).state).toBe("disabled");
    expect(report_error).toHaveBeenCalledTimes(1);
  });

  test("a disabled endpoint is attempted no more, and more failures elsewhere report nothing new", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await fail_n(ep.id, npo, 14);
    report_error.mockReset();
    const ev = await insert_event(t, npo);
    await t.db.insert(deliveries).values({
      endpoint_id: ep.id,
      event_id: ev,
      event_type: "payment.settled",
      result: "retrying",
      next_attempt_at: sql`now()`,
    });
    const [d] = await t.db
      .select()
      .from(deliveries)
      .where(eq(deliveries.event_id, ev));
    const transport = answering(500);

    expect(await attempt_delivery(db(), d.id, { transport })).toBe("skipped");
    expect(transport).not.toHaveBeenCalled();
    expect(report_error).not.toHaveBeenCalled();
    expect((await endpoint(ep.id)).consecutive_failures).toBe(14);
  });

  test("a delivered event in between resets the run: failures must be in a row", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await fail_n(ep.id, npo, 13);
    const d = await queued(ep.id, await insert_event(t, npo));
    await attempt_delivery(db(), d.id, { transport: answering(204) });
    expect(await endpoint(ep.id)).toMatchObject({ consecutive_failures: 0 });
    await fail_n(ep.id, npo, 13);
    expect((await endpoint(ep.id)).state).toBe("enabled");
  });

  test("a passing signed test brings a disabled endpoint back with its count reset, once", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await fail_n(ep.id, npo, 14);
    expect((await endpoint(ep.id)).state).toBe("disabled");

    const r = await send_test(db(), npo, ep.id, { transport: answering(204) });

    expect(r).toMatchObject({
      delivered: true,
      endpoint: { state: "enabled", consecutive_failures: 0 },
    });
    // and it takes deliveries again
    const d = await queued(ep.id, await insert_event(t, npo));
    expect(
      await attempt_delivery(db(), d.id, { transport: answering(204) })
    ).toBe("delivered");
  });
});

describe("send_test", () => {
  test("sends a signed test.ping to this endpoint alone, records it in the log, and writes no event", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const other = await enabled(npo, "https://other.example.org/in");
    const transport: Transport = vi.fn(async () => ({
      status: 204,
      reason: null,
      excerpt: "ok",
    }));

    const r = await send_test(db(), npo, ep.id, { transport });

    expect(transport).toHaveBeenCalledTimes(1);
    const req = (transport as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(req.url).toBe("https://hooks.example.org/in");
    const env = JSON.parse(req.body);
    expect(env).toMatchObject({ type: "test.ping", seq: 0 });
    expect(env.id).toMatch(/^test_/);
    expect(req.headers["webhook-id"]).toBe(env.id);
    // signed with the endpoint's own secret, so the partner can verify it
    expect(req.headers["webhook-signature"]).toBe(
      sign(
        [ep.secret],
        env.id,
        Number(req.headers["webhook-timestamp"]),
        req.body
      )
    );
    // a passing test and a counted failure leave their times
    expect((await endpoint(ep.id)).last_success_at).not.toBeNull();
    expect(r).toMatchObject({
      delivered: true,
      status: 204,
      excerpt: "ok",
      reason: null,
      at: expect.any(String),
    });
    expect(await t.db.select().from(partner_events)).toEqual([]);
    const rows = await t.db.select().from(deliveries);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      endpoint_id: ep.id,
      event_type: "test.ping",
      result: "delivered",
      last_status: 204,
      next_attempt_at: null,
    });
    expect(rows[0].endpoint_id).not.toBe(other.id);
  });

  test("a 204 enables an endpoint awaiting its test and queues what it missed; any other answer leaves it waiting", async () => {
    const npo = await tenant();
    const made = await create_endpoint(db(), {
      npo_id: npo,
      url: "https://hooks.example.org/in",
    });
    if (!made.ok) throw new Error("create failed");
    await t.db
      .update(endpoints)
      .set({ created_at: sql`now() - interval '1 day'` })
      .where(eq(endpoints.id, made.endpoint.id));
    const ev = await insert_event(t, npo);

    const bad = await send_test(db(), npo, made.endpoint.id, {
      transport: answering(500),
    });
    expect(bad).toMatchObject({
      delivered: false,
      status: 500,
      endpoint: { state: "awaiting_test" },
    });
    expect((await t.db.select().from(deliveries)).map((d) => d.result)).toEqual(
      ["failed"]
    );

    const good = await send_test(db(), npo, made.endpoint.id, {
      transport: answering(204),
    });
    expect(good).toMatchObject({
      delivered: true,
      endpoint: { state: "enabled" },
    });
    const rows = await t.db.select().from(deliveries);
    expect(rows.find((d) => d.event_id === ev)?.result).toBe("retrying");
  });

  test("a test of a url the partner changed meanwhile does not enable the new one", async () => {
    const npo = await tenant();
    const made = await create_endpoint(db(), {
      npo_id: npo,
      url: "https://old.example.org/in",
    });
    if (!made.ok) throw new Error("create failed");
    const transport: Transport = async () => {
      await t.db
        .update(endpoints)
        .set({ url: "https://new.example.org/in" })
        .where(eq(endpoints.id, made.endpoint.id));
      return { status: 204, reason: null, excerpt: "" };
    };

    const r = await send_test(db(), npo, made.endpoint.id, { transport });

    expect(r?.delivered).toBe(true);
    expect((await endpoint(made.endpoint.id)).state).toBe("awaiting_test");
  });

  test("an endpoint removed while its test is out answers null, not an error", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const transport: Transport = async () => {
      await t.db.delete(endpoints).where(eq(endpoints.id, ep.id));
      return { status: 204, reason: null, excerpt: "" };
    };
    expect(await send_test(db(), npo, ep.id, { transport })).toBeNull();
  });

  test("any 2xx answer passes a test, 200 as well as 204, and the status is recorded", async () => {
    const npo = await tenant();
    for (const status of [200, 202, 299]) {
      const made = await create_endpoint(db(), {
        npo_id: npo,
        url: `https://s${status}.example.org/in`,
      });
      if (!made.ok) throw new Error("create failed");
      const r = await send_test(db(), npo, made.endpoint.id, {
        transport: answering(status),
      });
      expect(r, String(status)).toMatchObject({
        delivered: true,
        status,
        endpoint: { state: "enabled" },
      });
      const [row] = await t.db
        .select()
        .from(deliveries)
        .where(eq(deliveries.endpoint_id, made.endpoint.id));
      expect(row).toMatchObject({ result: "delivered", last_status: status });
    }
    // a redirect and a 4xx are not a pass
    const npo_b = await tenant();
    const other = await create_endpoint(db(), {
      npo_id: npo_b,
      url: "https://no.example.org/in",
    });
    if (!other.ok) throw new Error("create failed");
    for (const status of [301, 400]) {
      const r = await send_test(db(), npo_b, other.endpoint.id, {
        transport: answering(status),
      });
      expect(r).toMatchObject({
        delivered: false,
        endpoint: { state: "awaiting_test" },
      });
    }
  });

  test("a failed test counts toward nothing: no failure count, no disable", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    for (let i = 0; i < 20; i++) {
      await send_test(db(), npo, ep.id, { transport: answering(500) });
    }
    expect(await endpoint(ep.id)).toMatchObject({
      state: "enabled",
      consecutive_failures: 0,
    });
    expect(report_error).not.toHaveBeenCalled();
  });

  test("a paused endpoint stays paused even when its test passes", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await t.db
      .update(endpoints)
      .set({ state: "paused" })
      .where(eq(endpoints.id, ep.id));
    const r = await send_test(db(), npo, ep.id, { transport: answering(204) });
    expect(r?.endpoint.state).toBe("paused");
  });

  test("reports why nothing was delivered: redirect, timeout, unreachable, certificate, refused url", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const run = (transport: Transport) =>
      send_test(db(), npo, ep.id, { transport });
    const coded = (code: string) => Object.assign(new Error(code), { code });

    expect(await run(answering(302))).toMatchObject({
      status: 302,
      reason: "redirect",
      delivered: false,
    });
    expect(
      await run(answering(new DOMException("t", "TimeoutError") as never))
    ).toMatchObject({ status: null, reason: "timeout" });
    expect(await run(answering(coded("ECONNREFUSED")))).toMatchObject({
      reason: "unreachable",
    });
    expect(await run(answering(coded("CERT_HAS_EXPIRED")))).toMatchObject({
      reason: "invalid_certificate",
    });
    await t.db
      .update(endpoints)
      .set({ url: "http://10.0.0.1/in" })
      .where(eq(endpoints.id, ep.id));
    const refused = answering(204);
    expect(await run(refused)).toMatchObject({ reason: "refused_url" });
    expect(refused).not.toHaveBeenCalled();
  });

  test("the excerpt is cut to 500 characters", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const transport: Transport = async () => ({
      status: 400,
      reason: null,
      excerpt: "x".repeat(900),
    });
    const r = await send_test(db(), npo, ep.id, { transport });
    expect(r?.excerpt).toHaveLength(500);
  });

  test("another nonprofit's endpoint is not found, and nothing is sent", async () => {
    const mine = await tenant();
    const theirs = await tenant();
    const other = await enabled(theirs);
    const transport = answering(204);
    expect(await send_test(db(), mine, other.id, { transport })).toBeNull();
    expect(transport).not.toHaveBeenCalled();
    expect(await send_test(db(), mine, "nope", { transport })).toBeNull();
  });

  test("a test is not an event: the log has it, resend refuses it, the pull never sees it", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await send_test(db(), npo, ep.id, { transport: answering(204) });
    const [row] = await t.db.select().from(deliveries);
    expect(await resend_delivery(db(), npo, ep.id, row.event_id)).toEqual({
      ok: false,
      code: "not_found",
    });
  });
});

describe("list_deliveries", () => {
  const seed = async (npo: number, ep: string, count: number) => {
    for (let i = 0; i < count; i++) {
      const ev = await insert_event(t, npo);
      await t.db.insert(deliveries).values({
        endpoint_id: ep,
        event_id: ev,
        event_type: "payment.settled",
        result: i % 2 === 0 ? "delivered" : "abandoned",
        attempts: 1,
        last_status: i % 2 === 0 ? 204 : 500,
        occurred_at: new Date(Date.now() - (count - i) * 1000).toISOString(),
      });
    }
  };

  test("pages newest first with a cursor that reaches every row once", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await seed(npo, ep.id, 7);

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    for (;;) {
      const r = await list_deliveries(db(), npo, ep.id, { limit: 3, cursor });
      if (!r.ok) throw new Error("list failed");
      pages += 1;
      seen.push(...r.deliveries.map((d) => d.event_id));
      if (!r.next_cursor) break;
      cursor = r.next_cursor;
    }

    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(7);
    const all = await t.db.select().from(deliveries);
    const newest_first = all
      .sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))
      .map((d) => d.event_id);
    expect(seen).toEqual(newest_first);
  });

  test("filters by result, and each row carries what the partner reads", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await seed(npo, ep.id, 6);

    const r = await list_deliveries(db(), npo, ep.id, { result: "abandoned" });
    if (!r.ok) throw new Error("list failed");

    expect(r.deliveries).toHaveLength(3);
    expect(r.next_cursor).toBeNull();
    expect(r.deliveries[0]).toEqual({
      event_id: expect.any(String),
      type: "payment.settled",
      result: "abandoned",
      attempts: 1,
      last_attempt_at: expect.any(String),
      last_status: 500,
      next_attempt_at: null,
      created_at: expect.any(String),
    });
  });

  test("rows queued by the database's own clock page without a repeat or a gap", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    for (let i = 0; i < 5; i++) await fan_out(db(), await insert_event(t, npo));
    // microsecond times, one apart, which a millisecond cursor would tie
    await t.db.execute(sql`
      update partner_webhook_deliveries d set occurred_at = base + n * interval '1 microsecond'
      from (select id, row_number() over (order by id) as n, now() as base from partner_webhook_deliveries) x
      where d.id = x.id`);
    const seen: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const r = await list_deliveries(db(), npo, ep.id, { limit: 2, cursor });
      if (!r.ok) throw new Error("list failed");
      seen.push(...r.deliveries.map((d) => d.event_id));
      if (!r.next_cursor) break;
      cursor = r.next_cursor;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
  });

  test("a row retried between pages neither skips nor repeats a row", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    for (let i = 0; i < 6; i++) {
      await t.db.insert(deliveries).values({
        endpoint_id: ep.id,
        event_id: `evt_walk_${i}`,
        event_type: "payment.settled",
        result: "retrying",
        attempts: 1,
        occurred_at: new Date(Date.now() - (60 - i) * 1000).toISOString(),
        last_attempt_at: new Date(Date.now() - (60 - i) * 1000).toISOString(),
      });
    }
    const first = await list_deliveries(db(), npo, ep.id, { limit: 3 });
    if (!first.ok) throw new Error("list failed");
    expect(first.deliveries.map((d) => d.event_id)).toEqual([
      "evt_walk_5",
      "evt_walk_4",
      "evt_walk_3",
    ]);
    // between the pages the two oldest rows are retried, so their attempt
    // times jump to now: they must stay where the walk expects them
    await t.db
      .update(deliveries)
      .set({
        attempts: 2,
        last_attempt_at: sql`now()`,
        next_attempt_at: sql`now()`,
      })
      .where(sql`${deliveries.event_id} in ('evt_walk_0', 'evt_walk_1')`);

    const second = await list_deliveries(db(), npo, ep.id, {
      limit: 3,
      cursor: first.next_cursor ?? undefined,
    });
    if (!second.ok) throw new Error("list failed");

    expect(second.deliveries.map((d) => d.event_id)).toEqual([
      "evt_walk_2",
      "evt_walk_1",
      "evt_walk_0",
    ]);
    expect(second.next_cursor).toBeNull();
  });

  test("rows sharing one attempt time page by id, each once", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const at = "2026-01-02T03:04:05.000Z";
    await t.db.insert(deliveries).values(
      Array.from({ length: 7 }, (_, i) => ({
        endpoint_id: ep.id,
        event_id: `evt_tie_${i}`,
        event_type: "payment.settled",
        result: "delivered" as const,
        attempts: 1,
        occurred_at: at,
        last_attempt_at: at,
      }))
    );
    const seen: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const r = await list_deliveries(db(), npo, ep.id, { limit: 2, cursor });
      if (!r.ok) throw new Error("list failed");
      seen.push(...r.deliveries.map((d) => d.event_id));
      if (!r.next_cursor) break;
      cursor = r.next_cursor;
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
  });

  test("a delivery not yet attempted has no attempt time", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await queued(ep.id, await insert_event(t, npo));
    const r = await list_deliveries(db(), npo, ep.id, {});
    if (!r.ok) throw new Error("list failed");
    expect(r.deliveries[0]).toMatchObject({
      result: "retrying",
      attempts: 0,
      last_attempt_at: null,
    });
  });

  test("another nonprofit's endpoint is not found; a mangled cursor is refused", async () => {
    const mine = await tenant();
    const theirs = await tenant();
    const other = await enabled(theirs);
    const own = await enabled(mine);
    expect(await list_deliveries(db(), mine, other.id, {})).toEqual({
      ok: false,
      code: "not_found",
    });
    expect(
      await list_deliveries(db(), mine, own.id, { cursor: "garbage" })
    ).toEqual({ ok: false, code: "bad_cursor" });
    // each valid but for one part: a time Postgres would refuse, an id that
    // is not a uuid
    const cursor = (raw: string) => Buffer.from(raw).toString("base64url");
    for (const raw of [
      "2026-01-01T00:00:00Z|not-a-uuid",
      "tomorrow|00000000-0000-4000-8000-000000000000",
      "1|00000000-0000-4000-8000-000000000000",
      // the right shape, not a date
      "2026-13-45T00:00:00Z|00000000-0000-4000-8000-000000000000",
      "2026-02-30T00:00:00Z|00000000-0000-4000-8000-000000000000",
      "0000-01-01T00:00:00Z|00000000-0000-4000-8000-000000000000",
    ]) {
      expect(
        await list_deliveries(db(), mine, own.id, { cursor: cursor(raw) }),
        raw
      ).toEqual({ ok: false, code: "bad_cursor" });
    }
  });

  test("never shows another endpoint's deliveries", async () => {
    const npo = await tenant();
    const a = await enabled(npo);
    const b = await enabled(npo, "https://b.example.org/in");
    await seed(npo, b.id, 2);
    const r = await list_deliveries(db(), npo, a.id, {});
    expect(r).toMatchObject({ ok: true, deliveries: [] });
  });
});

describe("resend_delivery", () => {
  test("brings an abandoned or failed delivery back to retrying, due now, with a fresh window", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    for (const result of ["abandoned", "failed"] as const) {
      const ev = await insert_event(t, npo);
      await t.db.insert(deliveries).values({
        endpoint_id: ep.id,
        event_id: ev,
        event_type: "payment.settled",
        result,
        attempts: 4,
        last_status: 500,
        created_at: new Date(Date.now() - 5 * 24 * 3600 * 1000).toISOString(),
      });

      const r = await resend_delivery(db(), npo, ep.id, ev);

      expect(r).toMatchObject({
        ok: true,
        delivery: { event_id: ev, result: "retrying", attempts: 4 },
      });
      const [row] = await t.db
        .select()
        .from(deliveries)
        .where(eq(deliveries.event_id, ev));
      expect(Date.now() - Date.parse(row.created_at)).toBeLessThan(60_000);
      expect(row.next_attempt_at).not.toBeNull();
    }
  });

  test("a delivered event is sent again when asked, and the same row is used", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const ev = await insert_event(t, npo);
    const d = await queued(ep.id, ev);
    await attempt_delivery(db(), d.id, { transport: answering(204) });

    const r = await resend_delivery(db(), npo, ep.id, ev);

    expect(r).toMatchObject({ ok: true, delivery: { result: "retrying" } });
    expect(await t.db.select().from(deliveries)).toHaveLength(1);
    const again = answering(204);
    expect(await attempt_delivery(db(), d.id, { transport: again })).toBe(
      "delivered"
    );
    expect(
      JSON.parse((again as ReturnType<typeof vi.fn>).mock.calls[0][0].body).id
    ).toBe(ev);
  });

  test("an event nobody sent this endpoint yet is queued", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const ev = await insert_event(t, npo);
    expect(await resend_delivery(db(), npo, ep.id, ev)).toMatchObject({
      ok: true,
      delivery: { result: "retrying", attempts: 0 },
    });
  });

  test("refuses an event past the 90 days kept, one that is gone, and one the endpoint does not take", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const aged = await insert_event(t, npo, { age_days: 91 });
    expect(await resend_delivery(db(), npo, ep.id, aged)).toEqual({
      ok: false,
      code: "retention_expired",
    });
    // pruned with its event, the delivery row is all that is left
    const gone = await insert_event(t, npo);
    await t.db.insert(deliveries).values({
      endpoint_id: ep.id,
      event_id: gone,
      event_type: "payment.settled",
      result: "abandoned",
    });
    await t.db.delete(partner_events).where(eq(partner_events.id, gone));
    expect(await resend_delivery(db(), npo, ep.id, gone)).toEqual({
      ok: false,
      code: "retention_expired",
    });
    expect(await resend_delivery(db(), npo, ep.id, "evt_nope")).toEqual({
      ok: false,
      code: "not_found",
    });
    await t.db
      .update(endpoints)
      .set({ event_types: ["payout.settled"] })
      .where(eq(endpoints.id, ep.id));
    const other = await insert_event(t, npo);
    expect(await resend_delivery(db(), npo, ep.id, other)).toEqual({
      ok: false,
      code: "not_subscribed",
    });
    expect(
      (await t.db.select().from(deliveries)).filter((d) => d.event_id === aged)
    ).toEqual([]);
  });

  test("an endpoint that is paused, disabled or awaiting its test refuses a resend, and queues nothing", async () => {
    const npo = await tenant();
    const ev = await insert_event(t, npo);
    for (const state of ["paused", "disabled", "awaiting_test"] as const) {
      const ep = await enabled(
        npo,
        `https://${state.replace("_", "-")}.example.org/in`
      );
      await t.db
        .update(endpoints)
        .set({ state })
        .where(eq(endpoints.id, ep.id));
      expect(await resend_delivery(db(), npo, ep.id, ev)).toMatchObject({
        ok: false,
        code: "invalid_state",
      });
      await t.db.delete(endpoints).where(eq(endpoints.id, ep.id));
    }
    expect(await t.db.select().from(deliveries)).toEqual([]);
  });

  test("a resend is refused while the delivery's attempt is in flight, and changes nothing", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const ev = await insert_event(t, npo);
    const d = await queued(ep.id, ev);
    const seen: unknown[] = [];
    const transport: Transport = async () => {
      // the partner presses resend while this very attempt is being sent
      seen.push(await resend_delivery(db(), npo, ep.id, ev));
      return { status: 500, reason: null, excerpt: "" };
    };

    await attempt_delivery(db(), d.id, { transport });

    expect(seen).toEqual([{ ok: false, code: "delivery_in_flight" }]);
    // the attempt recorded its own result, with its own backoff
    const after = await delivery(d.id);
    expect(after).toMatchObject({
      result: "retrying",
      attempts: 1,
      last_status: 500,
      claimed_until: null,
    });
    const [{ wait }] = (
      await t.db.execute(
        sql`select extract(epoch from (next_attempt_at - now())) as wait from partner_webhook_deliveries where id = ${d.id}`
      )
    ).rows as { wait: number }[];
    expect(Number(wait)).toBeGreaterThan(20);
    // once it has finished, a resend goes through
    expect(await resend_delivery(db(), npo, ep.id, ev)).toMatchObject({
      ok: true,
      delivery: { result: "retrying" },
    });
  });

  test("a claim that lapsed without a result no longer blocks a resend", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const ev = await insert_event(t, npo);
    const d = await queued(ep.id, ev);
    await t.db
      .update(deliveries)
      .set({ claimed_until: sql`now() + interval '1 minute'` })
      .where(eq(deliveries.id, d.id));
    expect(await resend_delivery(db(), npo, ep.id, ev)).toEqual({
      ok: false,
      code: "delivery_in_flight",
    });
    await t.db
      .update(deliveries)
      .set({ claimed_until: sql`now() - interval '1 second'` })
      .where(eq(deliveries.id, d.id));
    expect(await resend_delivery(db(), npo, ep.id, ev)).toMatchObject({
      ok: true,
    });
  });

  test("a resend keeps a row's place in the log, and a fresh one takes the event's own time", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const ev = await insert_event(t, npo);
    const at = "2026-01-02T03:04:05.000Z";
    await t.db.insert(deliveries).values({
      endpoint_id: ep.id,
      event_id: ev,
      event_type: "payment.settled",
      result: "abandoned",
      attempts: 3,
      occurred_at: at,
    });
    await resend_delivery(db(), npo, ep.id, ev);
    const [kept] = await t.db
      .select()
      .from(deliveries)
      .where(eq(deliveries.event_id, ev));
    expect(Date.parse(kept.occurred_at)).toBe(Date.parse(at));

    const fresh = await insert_event(t, npo);
    await resend_delivery(db(), npo, ep.id, fresh);
    const [row] = await t.db
      .select()
      .from(deliveries)
      .where(eq(deliveries.event_id, fresh));
    const [event] = await t.db
      .select()
      .from(partner_events)
      .where(eq(partner_events.id, fresh));
    expect(Date.parse(row.occurred_at)).toBe(Date.parse(event.created_at));
  });

  test("a resend leaves the last real attempt's time alone", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const ev = await insert_event(t, npo);
    const at = "2026-01-02T03:04:05.000Z";
    await t.db.insert(deliveries).values({
      endpoint_id: ep.id,
      event_id: ev,
      event_type: "payment.settled",
      result: "abandoned",
      attempts: 3,
      last_status: 500,
      last_attempt_at: at,
    });
    const r = await resend_delivery(db(), npo, ep.id, ev);
    expect(r).toMatchObject({
      ok: true,
      delivery: { last_attempt_at: at, last_status: 500 },
    });
  });

  test("another nonprofit's endpoint, or another nonprofit's event, is not found", async () => {
    const mine = await tenant();
    const theirs = await tenant();
    const my_ep = await enabled(mine);
    const their_ep = await enabled(theirs);
    const their_ev = await insert_event(t, theirs);
    expect(await resend_delivery(db(), mine, their_ep.id, their_ev)).toEqual({
      ok: false,
      code: "not_found",
    });
    expect(await resend_delivery(db(), mine, my_ep.id, their_ev)).toEqual({
      ok: false,
      code: "not_found",
    });
    expect(await t.db.select().from(deliveries)).toEqual([]);
  });
});

describe("expire", () => {
  test("gives up past 72 hours, alerting only for an enabled endpoint, and drops deliveries past 90 days", async () => {
    const npo = await tenant();
    const live = await enabled(npo);
    const quiet = await enabled(npo, "https://quiet.example.org/in");
    await t.db
      .update(endpoints)
      .set({ state: "paused" })
      .where(eq(endpoints.id, quiet.id));
    const old = new Date(Date.now() - RETRY_FOR_MS - 3600_000).toISOString();
    const values = async (
      endpoint_id: string,
      created_at: string,
      result: "retrying" | "delivered" = "retrying"
    ) => {
      const ev = await insert_event(t, npo);
      await t.db.insert(deliveries).values({
        endpoint_id,
        event_id: ev,
        event_type: "payment.settled",
        result,
        next_attempt_at: sql`now() - interval '1 minute'`,
        created_at,
        occurred_at: created_at,
      });
    };
    await values(live.id, old);
    await values(quiet.id, old);
    await values(
      live.id,
      new Date(Date.now() - 91 * 24 * 3600 * 1000).toISOString(),
      "delivered"
    );

    await expire(db());

    expect(report_error).toHaveBeenCalledTimes(1);
    expect(report_error.mock.calls[0][1]).toMatchObject({
      endpoint_id: live.id,
    });
    const rows = await t.db.select().from(deliveries);
    expect(rows).toHaveLength(2);
    expect(rows.every((d) => d.result === "abandoned")).toBe(true);
  });

  test("retention follows the event's own time: a resent old row goes on the schedule of an un-resent one", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const old = new Date(Date.now() - 91 * 24 * 3600 * 1000).toISOString();
    const recent = new Date(Date.now() - 1 * 24 * 3600 * 1000).toISOString();
    const row = (
      event_id: string,
      created_at: string,
      occurred_at: string
    ) => ({
      endpoint_id: ep.id,
      event_id,
      event_type: "payment.settled",
      result: "delivered" as const,
      attempts: 1,
      created_at,
      occurred_at,
    });
    await t.db.insert(deliveries).values([
      row("evt_plain_old", old, old),
      // sent again today: `created_at` was reset, the event's time was not
      row("evt_resent_old", recent, old),
      // an old window start does not matter when the event is recent
      row("evt_recent", old, recent),
    ]);

    await expire(db());

    expect(
      (await t.db.select().from(deliveries)).map((d) => d.event_id)
    ).toEqual(["evt_recent"]);
  });

  test("the cutoff is 90 days: a row at 89 days stays, and the 72-hour window follows created_at, not the event's time", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    const day = 24 * 3600 * 1000;
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const row = (
      event_id: string,
      created_at: string,
      occurred_at: string,
      result: "delivered" | "retrying"
    ) => ({
      endpoint_id: ep.id,
      event_id,
      event_type: "payment.settled",
      result,
      attempts: 1,
      created_at,
      occurred_at,
      next_attempt_at:
        result === "retrying" ? sql`now() - interval '1 second'` : null,
    });
    await t.db.insert(deliveries).values([
      row("evt_at_89_days", ago(89 * day), ago(89 * day), "delivered"),
      // an old event resent just now: its fresh 72 hours must hold
      row("evt_resent_old", ago(1000), ago(80 * day), "retrying"),
      // a recent event whose 72 hours ran out
      row("evt_stale", ago(RETRY_FOR_MS + 3600_000), ago(day), "retrying"),
    ]);

    await expire(db());

    const by = Object.fromEntries(
      (await t.db.select().from(deliveries)).map((d) => [d.event_id, d.result])
    );
    expect(by).toEqual({
      evt_at_89_days: "delivered",
      evt_resent_old: "retrying",
      evt_stale: "abandoned",
    });
  });

  test("an overlap still running is kept", async () => {
    const npo = await tenant();
    const ep = await enabled(npo);
    await rotate_endpoint(db(), npo, ep.id);
    await expire(db());
    expect(
      (await load(db(), npo, ep.id))?.previous_secret_sealed
    ).not.toBeNull();
    expect(secrets_of((await load(db(), npo, ep.id))!)).toHaveLength(2);
  });
});

describe("TenantIngress routing for hosted sites", () => {
  test("routes the nonprofit's own hosted site events URL over tenant_ingress without HMAC for delivery and test", async () => {
    const npo = await tenant();
    await t.db.insert(hosted_sites).values({
      npo_id: npo,
      label: "hope-water",
      state: "live",
      ready_at: new Date().toISOString(),
    });
    const ep = await enabled(
      npo,
      "https://hope-water.better.giving/api/sponsor/events"
    );
    const ev = await insert_event(t, npo);
    const d = await queued(ep.id, ev);
    const ingress = {
      fetch: vi.fn(async () => new Response(null, { status: 204 })),
    };

    expect(
      await attempt_delivery(db(), d.id, { tenant_ingress: ingress })
    ).toBe("delivered");
    const test_res = await send_test(db(), npo, ep.id, {
      tenant_ingress: ingress,
    });
    expect(test_res?.delivered).toBe(true);
    expect(ingress.fetch).toHaveBeenCalledTimes(2);
    for (const [url, init] of ingress.fetch.mock.calls as unknown as Array<
      [string, RequestInit]
    >) {
      expect(url).toBe("https://hope-water.better.giving/api/sponsor/events");
      const headers = init.headers as Record<string, string>;
      expect(headers["webhook-id"]).toBeTruthy();
      expect(headers["webhook-timestamp"]).toMatch(/^\d+$/);
      expect(headers["webhook-signature"]).toBeUndefined();
    }
  });

  test("never routes an external endpoint or another nonprofit's hosted site URL over tenant_ingress", async () => {
    const victim = await tenant();
    const attacker = await tenant();
    await t.db.insert(hosted_sites).values({
      npo_id: victim,
      label: "victim-org",
      state: "live",
      ready_at: new Date().toISOString(),
    });
    // attacker registers victim's hosted events URL as their own webhook, and
    // victim also registers an external non-registry webhook URL
    const spoof = await enabled(
      attacker,
      "https://victim-org.better.giving/api/sponsor/events"
    );
    const external = await enabled(victim, "https://hooks.example.org/in");
    const ev_spoof = await insert_event(t, attacker);
    const ev_ext = await insert_event(t, victim);
    const d_spoof = await queued(spoof.id, ev_spoof);
    const d_ext = await queued(external.id, ev_ext);
    const ingress = {
      fetch: vi.fn(async () => new Response(null, { status: 204 })),
    };
    const public_fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", public_fetch);
    try {
      expect(
        await attempt_delivery(db(), d_spoof.id, { tenant_ingress: ingress })
      ).toBe("delivered");
      expect(
        await attempt_delivery(db(), d_ext.id, { tenant_ingress: ingress })
      ).toBe("delivered");
      expect(ingress.fetch).not.toHaveBeenCalled();
      expect(public_fetch).toHaveBeenCalledTimes(2);
      for (const [, init] of public_fetch.mock.calls as unknown as Array<
        [string, RequestInit]
      >) {
        const headers = init.headers as Record<string, string>;
        expect(headers["webhook-signature"]).toMatch(/^v1,/);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("queue_initial_delivery", () => {
  test("queues a pre-existing event with a fresh retry window, re-queues delivered rows, and skips in-flight or ineligible endpoints", async () => {
    const npo = await tenant();
    const other_npo = await tenant();
    const created = await create_endpoint(db(), {
      npo_id: npo,
      url: "https://hooks.example.org/in",
    });
    if (!created.ok) throw new Error("create failed");
    const ep = created.endpoint;
    await t.db
      .update(endpoints)
      .set({ state: "enabled" })
      .where(eq(endpoints.id, ep.id));

    const paused = await create_endpoint(db(), {
      npo_id: npo,
      url: "https://paused.example.org/in",
    });
    if (!paused.ok) throw new Error("create paused failed");
    await t.db
      .update(endpoints)
      .set({ state: "paused" })
      .where(eq(endpoints.id, paused.endpoint.id));

    const unsub = await create_endpoint(db(), {
      npo_id: npo,
      url: "https://unsub.example.org/in",
      types: ["payment.settled"],
    });
    if (!unsub.ok) throw new Error("create unsub failed");
    await t.db
      .update(endpoints)
      .set({ state: "enabled" })
      .where(eq(endpoints.id, unsub.endpoint.id));

    const foreign = await enabled(other_npo, "https://other.example.org/in");

    const ev = await insert_event(t, npo, {
      type: "availability.changed",
      age_days: 5,
    });
    const [event_row] = await t.db
      .select({ created_at: partner_events.created_at })
      .from(partner_events)
      .where(eq(partner_events.id, ev));

    // fan_out skips events predating the endpoint; ineligible endpoints queue nothing
    await fan_out(db(), ev);
    await queue_initial_delivery(db(), paused.endpoint.id, ev);
    await queue_initial_delivery(db(), unsub.endpoint.id, ev);
    await queue_initial_delivery(db(), foreign.id, ev);
    expect(
      await t.db.select().from(deliveries).where(eq(deliveries.event_id, ev))
    ).toHaveLength(0);

    await queue_initial_delivery(db(), ep.id, ev);
    const [row] = await t.db
      .select()
      .from(deliveries)
      .where(
        and(eq(deliveries.endpoint_id, ep.id), eq(deliveries.event_id, ev))
      );
    expect(row).toMatchObject({
      event_type: "availability.changed",
      result: "retrying",
      attempts: 0,
      occurred_at: event_row!.created_at,
    });
    // fresh 72-hour window survives expire even though the event itself is 5 days old
    await expire(db());
    expect(
      await attempt_delivery(db(), row!.id, {
        transport: async () => ({ status: 204, excerpt: "", reason: null }),
      })
    ).toBe("delivered");

    // re-queueing a delivered row past its 72h window gives it a fresh window and immediate next_attempt_at
    await t.db
      .update(deliveries)
      .set({ created_at: sql`now() - interval '5 days'` })
      .where(eq(deliveries.id, row!.id));
    await queue_initial_delivery(db(), ep.id, ev);
    const [requeued] = await t.db
      .select()
      .from(deliveries)
      .where(
        and(eq(deliveries.endpoint_id, ep.id), eq(deliveries.event_id, ev))
      );
    expect(requeued).toMatchObject({ result: "retrying", attempts: 1 });
    expect(requeued!.next_attempt_at).not.toBeNull();
    // survives expire (>72h created_at was reset) and is immediately claimable
    await expire(db());
    expect(
      await attempt_delivery(db(), requeued!.id, {
        transport: async () => ({ status: 204, excerpt: "", reason: null }),
      })
    ).toBe("delivered");

    // an actively claimed delivery is left untouched
    const future = new Date(Date.now() + 60_000).toISOString();
    await t.db
      .update(deliveries)
      .set({ result: "delivered", claimed_until: future })
      .where(eq(deliveries.id, requeued!.id));
    await queue_initial_delivery(db(), ep.id, ev);
    const [claimed] = await t.db
      .select()
      .from(deliveries)
      .where(eq(deliveries.id, requeued!.id));
    expect(claimed?.result).toBe("delivered");
  });
});

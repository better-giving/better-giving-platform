import { createHmac } from "node:crypto";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { logged_db } from "#/__tests__/fixtures/locks";

const schedule = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../kit/queue", () => ({ schedule }));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("#/errors/report", () => ({ report_error }));

const { npos } = await import("../pg/schema/npo");
const { user } = await import("../pg/schema/auth");
const { partner_events, partner_keys, partner_tenants } = await import(
  "../pg/schema/partner"
);
const { create_test_db } = await import("../pg/test-utils/pglite");
const { event_host_set, mint_key } = await import("./keys");
const { emit_event, events_pull, push_events, reversal_get, split_amount } =
  await import("./events");
const {
  RETRY_FOR_MS,
  backoff_s,
  deliver_event,
  refresh_availability,
  sign,
  sweep_events,
  valid_host,
} = await import("./deliver");

type Db = Parameters<typeof mint_key>[0];
const as_db = (x: unknown) => x as Db;

let t: Awaited<ReturnType<typeof create_test_db>>;
const db = () => as_db(t.db);

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  schedule.mockClear();
  report_error.mockClear();
  await t.db.delete(partner_events);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(npos);
  await t.db.delete(user);
});

let seeded = 0;
const seed_tenant = async (): Promise<number> => {
  seeded += 1;
  const staff = (await seed_user(t.db, `ev-staff-${seeded}@test.com`))!;
  const npo = (await seed_npo(t.db, {
    registration_number: `EIN-EV${seeded}`,
  }))!;
  await mint_key(db(), { npo_id: npo.id, minted_by: staff.id });
  return npo.id;
};

const emit = (npo_id: number, key: string, extra: object = {}) =>
  emit_event(db(), {
    npo_id,
    type: "payment.settled",
    dedupe_key: key,
    data: { key, ...extra },
  });

const rows = (npo_id: number) =>
  t.db
    .select()
    .from(partner_events)
    .where(eq(partner_events.npo_id, npo_id))
    .orderBy(partner_events.seq);

describe("emit_event", () => {
  test("writes events with a rising seq and one push message each", async () => {
    const npo = await seed_tenant();
    const a = await emit(npo, "a");
    const b = await emit(npo, "b");

    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect((await rows(npo)).map((r) => r.seq)).toEqual([1, 2]);
  });

  test("a repeated delivery of the same change writes nothing", async () => {
    const npo = await seed_tenant();
    await emit(npo, "same");
    const again = await emit(npo, "same");

    expect(again).toEqual([]);
    expect(await rows(npo)).toHaveLength(1);
  });

  test("a nonprofit with no tenant has no events", async () => {
    const npo = (await seed_npo(t.db, { registration_number: "EIN-NONE" }))!;

    expect(await emit(npo.id, "x")).toEqual([]);
    expect(await rows(npo.id)).toEqual([]);
  });

  test("an event that can't be written is reported and leaves the caller's transaction standing", async () => {
    const npo = await seed_tenant();
    await t.db.transaction(async (tx) => {
      const msgs = await emit_event(as_db(tx), {
        npo_id: npo,
        type: "payment.settled",
        dedupe_key: "bad",
        // json can't carry a bigint: the insert throws inside the savepoint
        data: { n: 1n },
      });
      expect(msgs).toEqual([]);
      await tx
        .update(npos)
        .set({ name: "money moved" })
        .where(eq(npos.id, npo));
    });

    expect(report_error).toHaveBeenCalled();
    const [row] = await t.db.select().from(npos).where(eq(npos.id, npo));
    expect(row.name).toBe("money moved");
    expect(await rows(npo)).toEqual([]);
    // the failed write took no seq
    await emit(npo, "next");
    expect((await rows(npo)).map((r) => r.seq)).toEqual([1]);
  });

  test("a rolled-back change leaves no event and no gap", async () => {
    const npo = await seed_tenant();
    await t.db
      .transaction(async (tx) => {
        await emit_event(as_db(tx), {
          npo_id: npo,
          type: "payment.settled",
          dedupe_key: "gone",
          data: {},
        });
        throw new Error("money movement failed");
      })
      .catch(() => {});
    await emit(npo, "kept");

    expect((await rows(npo)).map((r) => [r.seq, r.dedupe_key])).toEqual([
      [1, "kept"],
    ]);
  });

  test("a second event takes the next seq, one past the tenant's counter", async () => {
    const npo = await seed_tenant();
    for (const k of ["w1", "w2", "w3"]) await emit(npo, k);

    expect((await rows(npo)).map((r) => [r.seq, r.dedupe_key])).toEqual([
      [1, "w1"],
      [2, "w2"],
      [3, "w3"],
    ]);
    const [tenant] = await t.db
      .select()
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, npo));
    expect(tenant.event_seq).toBe(3);
  });

  // pglite is one connection, so two writers can't overlap here. what a test
  // can pin is that the seq is read under the tenant row lock, before the
  // counter moves: without it two real writers would read the same seq
  test("the tenant row is locked for update before its seq is read and moved", async () => {
    const npo = await seed_tenant();
    const { db: logged, queries } = logged_db(t);

    await emit_event(as_db(logged), {
      npo_id: npo,
      type: "payment.settled",
      dedupe_key: "locked",
      data: {},
    });

    const read = queries.findIndex(
      (q) => q.includes('from "partner_tenants"') && /\sfor update/.test(q)
    );
    const bump = queries.findIndex((q) =>
      q.startsWith('update "partner_tenants"')
    );
    expect(read).toBeGreaterThanOrEqual(0);
    expect(bump).toBeGreaterThan(read);
  });

  // `now()` is the transaction's start, so a long transaction would stamp its
  // event earlier than one a shorter, later transaction committed first
  test("created_at is the write's own time, not its transaction's start", async () => {
    const npo = await seed_tenant();
    await t.db.transaction(async (tx) => {
      await emit_event(as_db(tx), {
        npo_id: npo,
        type: "payment.settled",
        dedupe_key: "first",
        data: {},
      });
      await new Promise((r) => setTimeout(r, 20));
      await emit_event(as_db(tx), {
        npo_id: npo,
        type: "payment.settled",
        dedupe_key: "second",
        data: {},
      });
    });

    const [a, b] = await rows(npo);
    expect(new Date(b.created_at).getTime()).toBeGreaterThan(
      new Date(a.created_at).getTime()
    );
  });

  test("push_events sends what emit returned, and swallows a queue failure", async () => {
    const npo = await seed_tenant();
    const msgs = await emit(npo, "p");
    await push_events(msgs);
    expect(schedule).toHaveBeenCalledTimes(1);

    schedule.mockRejectedValueOnce(new Error("qstash down"));
    await expect(push_events(msgs)).resolves.toBeUndefined();
    expect(report_error).toHaveBeenCalled();
  });
});

describe("events_pull", () => {
  test("returns an event the push missed, and a cursor to continue from", async () => {
    const npo = await seed_tenant();
    for (const k of ["a", "b", "c"]) await emit(npo, k);

    const first = await events_pull(db(), npo, 0, 2);
    if (first.expired) throw new Error("not expired");
    expect(first.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(first.next_cursor).toBe(2);
    expect(first.events[0]).toMatchObject({
      type: "payment.settled",
      data: { key: "a" },
    });

    const rest = await events_pull(db(), npo, first.next_cursor, 100);
    if (rest.expired) throw new Error("not expired");
    expect(rest.events.map((e) => e.seq)).toEqual([3]);

    const none = await events_pull(db(), npo, 3, 100);
    expect(none).toEqual({ expired: false, events: [], next_cursor: 3 });
  });

  test("reads only its own nonprofit's events", async () => {
    const mine = await seed_tenant();
    const theirs = await seed_tenant();
    await emit(mine, "mine");
    await emit(theirs, "theirs");

    const r = await events_pull(db(), mine, 0, 100);
    if (r.expired) throw new Error("not expired");
    expect(r.events.map((e) => e.data.key)).toEqual(["mine"]);
  });

  test("a cursor behind the 90 days kept is expired", async () => {
    const npo = await seed_tenant();
    for (const k of ["a", "b", "c"]) await emit(npo, k);
    const old = new Date(Date.now() - 91 * 24 * 3600 * 1000).toISOString();
    await t.db
      .update(partner_events)
      .set({ created_at: old })
      .where(eq(partner_events.dedupe_key, "a"));
    await t.db
      .update(partner_events)
      .set({ created_at: old })
      .where(eq(partner_events.dedupe_key, "b"));

    // 1 is older than the window and 2 was its successor: a reader at 1 lost 2
    expect(await events_pull(db(), npo, 1, 100)).toEqual({
      expired: true,
      newest_seq: 3,
    });
    // a reader at 2 has everything still kept
    const ok = await events_pull(db(), npo, 2, 100);
    expect(ok.expired).toBe(false);
    // the very start is never expired
    expect((await events_pull(db(), npo, 0, 100)).expired).toBe(false);
  });

  test("a quiet tenant whose events have all aged out expires a cursor behind its newest seq only", async () => {
    const npo = await seed_tenant();
    for (const k of ["a", "b"]) await emit(npo, k);
    await t.db
      .update(partner_events)
      .set({
        created_at: new Date(Date.now() - 91 * 24 * 3600 * 1000).toISOString(),
      })
      .where(eq(partner_events.npo_id, npo));

    // seq 2 was handed out and is gone: a reader at 1 lost it
    expect(await events_pull(db(), npo, 1, 100)).toEqual({
      expired: true,
      newest_seq: 2,
    });
    // a reader at the newest seq has missed nothing
    expect(await events_pull(db(), npo, 2, 100)).toEqual({
      expired: false,
      events: [],
      next_cursor: 2,
    });
  });

  test("a cursor past the newest seq is expired, naming the newest", async () => {
    const npo = await seed_tenant();
    const empty = await seed_tenant();
    for (const k of ["a", "b"]) await emit(npo, k);

    expect(await events_pull(db(), npo, 5, 100)).toEqual({
      expired: true,
      newest_seq: 2,
    });
    expect(await events_pull(db(), empty, 1, 100)).toEqual({
      expired: true,
      newest_seq: 0,
    });
    // at the newest is caught up, not ahead
    expect(await events_pull(db(), npo, 2, 100)).toEqual({
      expired: false,
      events: [],
      next_cursor: 2,
    });
  });
});

describe("reversal_get", () => {
  test("a reversal reads back as its newest event holds it, to its own tenant only", async () => {
    const mine = await seed_tenant();
    const theirs = await seed_tenant();
    for (const [kind, key] of [
      ["dispute_opened", "1"],
      ["dispute_lost", "2"],
    ]) {
      await emit_event(db(), {
        npo_id: mine,
        type: "payment.disputed",
        dedupe_key: key,
        ref: "dp_1",
        data: { id: "dp_1", kind },
      });
    }

    expect(await reversal_get(db(), mine, "dp_1")).toMatchObject({
      kind: "dispute_lost",
    });
    expect(await reversal_get(db(), theirs, "dp_1")).toBeNull();
    expect(await reversal_get(db(), mine, "dp_missing")).toBeNull();
  });
});

describe("split_amount", () => {
  const parts = {
    gift: 1000,
    gift_fee_cover: 30,
    contribution: 150,
    contribution_fee_cover: 5,
  };
  const sum = (a: typeof parts) => Object.values(a).reduce((n, x) => n + x, 0);

  test("the whole, or more, is every part", () => {
    expect(split_amount(parts, 1185)).toEqual(parts);
    expect(split_amount(parts, 5000)).toEqual(parts);
  });

  test("a share is proportional and sums to the total", () => {
    for (const total of [1, 7, 100, 592, 1184]) {
      expect(sum(split_amount(parts, total))).toBe(total);
    }
    expect(split_amount(parts, 592)).toEqual({
      gift: 500,
      gift_fee_cover: 15,
      contribution: 75,
      contribution_fee_cover: 2,
    });
  });
});

describe("sign and valid_host", () => {
  test("signs id.timestamp.body with the key bytes after whsec_, one signature per secret", () => {
    const key = Buffer.from("k".repeat(32)).toString("base64");
    const mac = createHmac("sha256", Buffer.from(key, "base64"))
      .update("evt_1.1700000000.{}")
      .digest("base64");

    expect(sign([`whsec_${key}`], "evt_1", 1700000000, "{}")).toBe(`v1,${mac}`);

    const two = sign(
      [`whsec_${key}`, "whsec_b3RoZXI="],
      "evt_1",
      1700000000,
      "{}"
    );
    expect(two.split(" ")).toHaveLength(2);
    expect(two.startsWith(`v1,${mac} v1,`)).toBe(true);
  });

  test("a host is a public lowercase name", () => {
    for (const ok of [
      "example.org",
      "giving.example.co.uk",
      "a-b.example.org",
    ]) {
      expect(valid_host(ok)).toBe(true);
    }
    for (const bad of [
      "localhost",
      "127.0.0.1",
      "10.0.0.1",
      "[::1]",
      "example.org:8443",
      "Example.org",
      "evil.example.org/path",
      "user@example.org",
      "db.internal",
      "printer.local",
      "nodots",
      "",
    ]) {
      expect(valid_host(bad)).toBe(false);
    }
  });

  test("backoff doubles from 30 seconds to an hour", () => {
    expect([1, 2, 3].map(backoff_s)).toEqual([30, 60, 120]);
    expect(backoff_s(50)).toBe(3600);
  });
});

describe("deliver_event", () => {
  const with_host = async (npo: number, host = "giving.example.org") => {
    await event_host_set(db(), npo, host);
  };
  const one_event = async (npo: number) => {
    const [row] = await emit(npo, `e-${crypto.randomUUID()}`).then(() =>
      rows(npo)
    );
    return row;
  };

  test("posts the envelope signed with the tenant's own secret, and a 204 ends it", async () => {
    const npo = await seed_tenant();
    await with_host(npo);
    const ev = await one_event(npo);
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));

    const r = await deliver_event(db(), ev.id, {
      fetcher: fetcher as never,
    });

    expect(r).toBe("delivered");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://giving.example.org/api/sponsor/events");
    expect(init.redirect).toBe("manual");
    const h = init.headers as Record<string, string>;
    expect(h["webhook-id"]).toBe(ev.id);
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ id: ev.id, seq: 1, type: "payment.settled" });
    // the signature verifies under the stored secret
    const { event_secret_get } = await import("./keys");
    const secret = (await event_secret_get(db(), npo))!;
    expect(h["webhook-signature"]).toBe(
      sign([secret], ev.id, Number(h["webhook-timestamp"]), init.body as string)
    );

    // delivered once: neither a second push nor the sweep sends it again
    expect(
      await deliver_event(db(), ev.id, { fetcher: fetcher as never })
    ).toBe("skipped");
    await sweep_events(db(), { fetcher: fetcher as never });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test("only a 204 is delivered: a 200 or 202 is retried", async () => {
    const npo = await seed_tenant();
    await with_host(npo);
    for (const status of [200, 202]) {
      const ev = await one_event(npo);
      const fetcher = vi.fn(async () => new Response(null, { status }));

      expect(
        await deliver_event(db(), ev.id, { fetcher: fetcher as never })
      ).toBe("failed");
      await t.db.delete(partner_events).where(eq(partner_events.id, ev.id));
    }
  });

  test("any answer but 204 is retried with a fresh signature until it is 204", async () => {
    const npo = await seed_tenant();
    await with_host(npo);
    await one_event(npo);
    const answers = [500, 409, 401, 200, 204];
    const fetcher = vi.fn(
      async () => new Response(null, { status: answers.shift()! })
    );
    let now = Date.now();
    const clock = () => now;
    const stamps: string[] = [];

    for (let i = 0; i < 5; i++) {
      const r = await sweep_events(db(), {
        fetcher: fetcher as never,
        now: clock,
      });
      expect(r.tried).toBe(1);
      const init = (fetcher.mock.calls as unknown as [string, RequestInit][])[
        i
      ][1];
      stamps.push(
        (init.headers as Record<string, string>)["webhook-timestamp"]
      );
      // a sweep before the backoff has passed tries nothing
      expect(
        (await sweep_events(db(), { fetcher: fetcher as never, now: clock }))
          .tried
      ).toBe(0);
      now += 3_700_000;
      await t.db
        .update(partner_events)
        .set({ next_attempt_at: sql`now() - interval '1 second'` })
        .where(isNotNull(partner_events.next_attempt_at));
    }

    const [row] = await rows(npo);
    expect(row.delivered_at).not.toBeNull();
    expect(row.attempts).toBe(5);
    expect(new Set(stamps).size).toBe(5);
  });

  test("what is due is the database's clock, not the host's", async () => {
    const npo = await seed_tenant();
    await with_host(npo);
    const ev = await one_event(npo);
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    const behind = () => Date.now() - 60 * 60 * 1000;

    expect(
      await deliver_event(db(), ev.id, {
        fetcher: fetcher as never,
        now: behind,
      })
    ).toBe("delivered");
  });

  test("the sweep drops what the pull no longer keeps before it sends", async () => {
    const npo = await seed_tenant();
    await with_host(npo);
    const old = await one_event(npo);
    await t.db
      .update(partner_events)
      .set({
        created_at: new Date(Date.now() - 91 * 24 * 3600 * 1000).toISOString(),
        delivered_at: sql`now()`,
        next_attempt_at: null,
      })
      .where(eq(partner_events.id, old.id));
    await emit(npo, "due");
    const kept_at_send: string[][] = [];
    const fetcher = vi.fn(async () => {
      kept_at_send.push((await rows(npo)).map((r) => r.dedupe_key));
      return new Response(null, { status: 204 });
    });

    await sweep_events(db(), { fetcher: fetcher as never });

    expect(kept_at_send).toEqual([["due"]]);
  });

  test("the sweep deletes only the rows past 90 days, delivered or not", async () => {
    const npo = await seed_tenant();
    await with_host(npo);
    for (const k of ["aged-undelivered", "aged-delivered", "recent"]) {
      await emit(npo, k);
    }
    const aged = new Date(Date.now() - 91 * 24 * 3600 * 1000).toISOString();
    for (const k of ["aged-undelivered", "aged-delivered"]) {
      await t.db
        .update(partner_events)
        .set({ created_at: aged })
        .where(eq(partner_events.dedupe_key, k));
    }
    await t.db
      .update(partner_events)
      .set({ delivered_at: sql`now()`, next_attempt_at: null })
      .where(eq(partner_events.dedupe_key, "aged-delivered"));
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));

    await sweep_events(db(), { fetcher: fetcher as never });

    expect((await rows(npo)).map((r) => r.dedupe_key)).toEqual(["recent"]);
    // the aged undelivered one went before it was ever sent
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test("an attempt in flight is claimed: a push or the sweep arriving meanwhile sends nothing", async () => {
    const npo = await seed_tenant();
    await with_host(npo);
    const ev = await one_event(npo);
    const inner = vi.fn(async () => new Response(null, { status: 204 }));
    const seen: { push?: string; swept?: number; lease_s?: number } = {};
    const fetcher = vi.fn(async () => {
      seen.push = await deliver_event(db(), ev.id, { fetcher: inner as never });
      seen.swept = (
        await sweep_events(db(), { fetcher: inner as never })
      ).tried;
      const [{ lease_s }] = (
        await t.db.execute(
          sql`select extract(epoch from (next_attempt_at - now())) as lease_s from partner_events where id = ${ev.id}`
        )
      ).rows as { lease_s: number }[];
      seen.lease_s = Number(lease_s);
      return new Response(null, { status: 204 });
    });

    expect(
      await deliver_event(db(), ev.id, { fetcher: fetcher as never })
    ).toBe("delivered");

    expect(seen.push).toBe("skipped");
    expect(seen.swept).toBe(0);
    expect(inner).not.toHaveBeenCalled();
    // the claim holds the event for about two minutes
    expect(seen.lease_s).toBeGreaterThan(90);
    expect(seen.lease_s).toBeLessThanOrEqual(120);
  });

  test("a claim whose attempt never recorded is retaken once its lease lapses", async () => {
    const npo = await seed_tenant();
    await with_host(npo);
    const ev = await one_event(npo);
    // a worker claimed the event and died: next_attempt_at is still its lease
    await t.db
      .update(partner_events)
      .set({ next_attempt_at: sql`now() + interval '100 seconds'` })
      .where(eq(partner_events.id, ev.id));
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));

    expect(
      await deliver_event(db(), ev.id, { fetcher: fetcher as never })
    ).toBe("skipped");
    await t.db
      .update(partner_events)
      .set({ next_attempt_at: sql`now() - interval '1 second'` })
      .where(eq(partner_events.id, ev.id));
    expect(
      await deliver_event(db(), ev.id, { fetcher: fetcher as never })
    ).toBe("delivered");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test("a host that fails is tried once per sweep, and the other hosts still get theirs", async () => {
    const down = await seed_tenant();
    const up = await seed_tenant();
    await with_host(down, "down.example.org");
    await with_host(up, "up.example.org");
    for (const k of ["d1", "d2", "d3"]) await emit(down, k);
    await emit(up, "u1");
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("down.")) throw new Error("timeout");
      return new Response(null, { status: 204 });
    });

    const r = await sweep_events(db(), { fetcher: fetcher as never });

    const hosts = (fetcher.mock.calls as unknown as [string][]).map(
      ([u]) => new URL(u).host
    );
    expect(hosts).toEqual(["down.example.org", "up.example.org"]);
    expect(r.tried).toBe(2);
    expect((await rows(up))[0].delivered_at).not.toBeNull();
    // the skipped two are untouched and due on the next sweep
    expect((await rows(down)).map((e) => e.attempts)).toEqual([1, 0, 0]);
  });

  test("a network failure is retried too", async () => {
    const npo = await seed_tenant();
    await with_host(npo);
    const ev = await one_event(npo);
    const fetcher = vi.fn(async () => {
      throw new Error("ECONNRESET");
    });

    expect(
      await deliver_event(db(), ev.id, { fetcher: fetcher as never })
    ).toBe("failed");
    const [row] = await rows(npo);
    expect(row.attempts).toBe(1);
    expect(row.last_status).toBeNull();
    expect(row.next_attempt_at).not.toBeNull();
  });

  test("a tenant with no host gets no push and can still pull", async () => {
    const npo = await seed_tenant();
    const ev = await one_event(npo);
    const fetcher = vi.fn();

    expect(
      await deliver_event(db(), ev.id, { fetcher: fetcher as never })
    ).toBe("no_host");
    expect(fetcher).not.toHaveBeenCalled();
    const pulled = await events_pull(db(), npo, 0, 100);
    if (pulled.expired) throw new Error("not expired");
    expect(pulled.events).toHaveLength(1);
  });

  test("gives up 72 hours after the commit, with an alert, and the pull still has it", async () => {
    const npo = await seed_tenant();
    await with_host(npo);
    const ev = await one_event(npo);
    const fetcher = vi.fn();
    await t.db
      .update(partner_events)
      .set({
        created_at: new Date(Date.now() - RETRY_FOR_MS - 60_000).toISOString(),
      })
      .where(eq(partner_events.id, ev.id));

    const r = await deliver_event(db(), ev.id, { fetcher: fetcher as never });

    expect(r).toBe("abandoned");
    expect(fetcher).not.toHaveBeenCalled();
    expect(report_error).toHaveBeenCalled();
    const [row] = await rows(npo);
    expect(row.abandoned_at).not.toBeNull();
    expect((await events_pull(db(), npo, 0, 100)).expired).toBe(false);
  });

  test("the host is only ever the staff-set one", async () => {
    const npo = await seed_tenant();
    expect(await event_host_set(db(), npo, "giving.example.org")).toBe(true);
    expect(await event_host_set(db(), 999_999, "giving.example.org")).toBe(
      false
    );
    const [tenant] = await t.db
      .select()
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, npo));
    expect(tenant.event_host).toBe("giving.example.org");
  });
});

describe("availability", () => {
  test("a changed rail writes an availability.changed event with no page view", async () => {
    const npo = await seed_tenant();
    await refresh_availability(db());
    const first = await events_pull(db(), npo, 0, 100);
    if (first.expired) throw new Error("not expired");
    expect(first.events.map((e) => e.type)).toEqual(["availability.changed"]);
    const rev1 = first.events[0].data.revision as number;

    // nothing changed: the sweep adds nothing
    await refresh_availability(db());
    expect((await rows(npo)).length).toBe(1);

    // staff turn the card rail off; no one reads readiness
    await t.db
      .update(npos)
      .set({ donate_methods: ["daf"] })
      .where(eq(npos.id, npo));
    await refresh_availability(db());

    const after = await events_pull(db(), npo, first.next_cursor, 100);
    if (after.expired) throw new Error("not expired");
    expect(after.events).toHaveLength(1);
    const body = after.events[0].data as {
      revision: number;
      rails: Record<string, { state: string }>;
    };
    expect(body.revision).toBe(rev1 + 1);
    expect(body.rails.card.state).toBe("unrequested");
  });
});

describe("sweep_events across sites", () => {
  const answer = (status: number) =>
    vi.fn(async () => new Response(null, { status }));

  test("a site's events never fill the batch: another site's is still pushed", async () => {
    const a = await seed_tenant();
    const b = await seed_tenant();
    await event_host_set(db(), a, "a.example.org");
    await event_host_set(db(), b, "b.example.org");
    for (let i = 0; i < 12; i++) await emit(a, `a-${i}`);
    await emit(b, "b-0");
    const fetcher = answer(204);

    const r = await sweep_events(db(), { fetcher: fetcher as never });

    // ten of a's, then b's: a's oldest do not crowd b out
    expect(r.tried).toBe(11);
    const [b_row] = await rows(b);
    expect(b_row.delivered_at).not.toBeNull();
    expect((await rows(a)).filter((e) => e.delivered_at).length).toBe(10);
  });

  test("a host that fails costs one attempt, and the others still go out", async () => {
    const a = await seed_tenant();
    const b = await seed_tenant();
    await event_host_set(db(), a, "a.example.org");
    await event_host_set(db(), b, "b.example.org");
    for (let i = 0; i < 4; i++) await emit(a, `a-${i}`);
    await emit(b, "b-0");
    const fetcher = vi.fn(async (url: string | URL | Request) =>
      String(url).includes("a.example.org")
        ? new Response(null, { status: 503 })
        : new Response(null, { status: 204 })
    );

    const r = await sweep_events(db(), { fetcher: fetcher as never });

    expect(r.tried).toBe(2);
    expect((await rows(b))[0].delivered_at).not.toBeNull();
    expect((await rows(a)).every((e) => e.delivered_at === null)).toBe(true);
  });

  test("an event past 72 hours is given up on and reported, even behind a host that is down", async () => {
    const a = await seed_tenant();
    await event_host_set(db(), a, "a.example.org");
    await emit(a, "old-1");
    await emit(a, "old-2");
    await t.db
      .update(partner_events)
      .set({ created_at: sql`now() - interval '73 hours'` });
    const fetcher = answer(503);

    await sweep_events(db(), { fetcher: fetcher as never });

    expect(fetcher).not.toHaveBeenCalled();
    expect((await rows(a)).every((e) => e.abandoned_at !== null)).toBe(true);
    expect(report_error).toHaveBeenCalledTimes(2);
    // the pull still serves them
    expect((await events_pull(db(), a, 0, 100)).expired).toBe(false);
  });
});

describe("events_pull never steps over a missing seq", () => {
  const delete_seqs = (npo: number, seqs: number[]) =>
    t.db
      .delete(partner_events)
      .where(
        and(eq(partner_events.npo_id, npo), inArray(partner_events.seq, seqs))
      );

  test("a cursor whose next event was cleaned up is expired, not skipped to the one after it", async () => {
    const npo = await seed_tenant();
    for (const k of ["a", "b", "c", "d", "e"]) await emit(npo, k);
    await delete_seqs(npo, [3, 4]);

    expect(await events_pull(db(), npo, 2, 100)).toMatchObject({
      expired: true,
    });
  });

  test("a page from the start ends before a hole, and the next pull from there is refused", async () => {
    const npo = await seed_tenant();
    for (const k of ["a", "b", "c", "d", "e"]) await emit(npo, k);
    await delete_seqs(npo, [3, 4]);

    const page = await events_pull(db(), npo, 0, 100);
    if (page.expired) throw new Error("not expired");
    expect(page.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(page.next_cursor).toBe(2);
    expect((await events_pull(db(), npo, page.next_cursor, 100)).expired).toBe(
      true
    );
  });

  test("an empty page below the newest seq is expired, and a caught-up cursor is not", async () => {
    const npo = await seed_tenant();
    for (const k of ["a", "b", "c"]) await emit(npo, k);
    await delete_seqs(npo, [3]);

    expect((await events_pull(db(), npo, 2, 100)).expired).toBe(true);
    await emit(npo, "d");
    await delete_seqs(npo, [4]);
    expect((await events_pull(db(), npo, 4, 100)).expired).toBe(false);
  });
});

describe("sweep_events fairness and alerts", () => {
  const due_rows = (npo: number, n: number, ago_s: number) =>
    t.db.insert(partner_events).values(
      Array.from({ length: n }, (_, i) => ({
        id: `evt_${npo}_${ago_s}_${i}`,
        npo_id: npo,
        seq: 1000 + i + ago_s,
        type: "payment.settled",
        dedupe_key: `bulk-${npo}-${ago_s}-${i}`,
        data: {},
        next_attempt_at: sql`now() - make_interval(secs => ${ago_s})`,
      }))
    );

  test("a down site's backlog past the scan cannot hide another site's retry", async () => {
    const a = await seed_tenant();
    const b = await seed_tenant();
    await event_host_set(db(), a, "a.example.org");
    await event_host_set(db(), b, "b.example.org");
    await due_rows(a, 600, 5000);
    await due_rows(b, 1, 10);
    const fetcher = vi.fn(async (url: string | URL | Request) =>
      String(url).includes("a.example.org")
        ? new Response(null, { status: 503 })
        : new Response(null, { status: 204 })
    );

    await sweep_events(db(), { fetcher: fetcher as never });

    const [b_row] = await rows(b);
    expect(b_row.delivered_at).not.toBeNull();
  });

  test("an event past 72 hours whose attempt is in flight is not given up on", async () => {
    const npo = await seed_tenant();
    await event_host_set(db(), npo, "p.example.org");
    await emit(npo, "leased");
    await emit(npo, "idle");
    await t.db
      .update(partner_events)
      .set({ created_at: sql`now() - interval '73 hours'` });
    // a push claimed "leased" and is still waiting on the site
    await t.db
      .update(partner_events)
      .set({ next_attempt_at: sql`now() + interval '100 seconds'` })
      .where(eq(partner_events.dedupe_key, "leased"));

    await sweep_events(db(), { fetcher: vi.fn() as never });

    const by_key = Object.fromEntries(
      (await rows(npo)).map((r) => [r.dedupe_key, r.abandoned_at])
    );
    expect(by_key.leased).toBeNull();
    expect(by_key.idle).not.toBeNull();
  });

  test("a sweep stops starting attempts once its time budget is spent, and leaves the rest due", async () => {
    const npo = await seed_tenant();
    await event_host_set(db(), npo, "slow.example.org");
    for (let i = 0; i < 6; i++) await emit(npo, `s-${i}`);
    let now = Date.now();
    // each answer is a 204, but slow: 100s of the sweep's clock apiece
    const fetcher = vi.fn(async () => {
      now += 100_000;
      return new Response(null, { status: 204 });
    });

    const r = await sweep_events(db(), {
      fetcher: fetcher as never,
      now: () => now,
    });

    expect(r.tried).toBeLessThan(6);
    expect(r.tried).toBeGreaterThan(0);
    const left = (await rows(npo)).filter((e) => e.delivered_at === null);
    expect(left).toHaveLength(6 - r.tried);
    expect(left.every((e) => e.next_attempt_at !== null)).toBe(true);
  });

  test("a giving-up on a site with no host is not reported as a failed push, and one with a host is", async () => {
    const pull_only = await seed_tenant();
    const pushed = await seed_tenant();
    await event_host_set(db(), pushed, "p.example.org");
    await emit(pull_only, "x");
    await emit(pushed, "y");
    await t.db
      .update(partner_events)
      .set({ created_at: sql`now() - interval '73 hours'` });

    await sweep_events(db(), { fetcher: vi.fn() as never });

    expect((await rows(pull_only))[0].abandoned_at).not.toBeNull();
    expect(report_error).toHaveBeenCalledTimes(1);
    expect(report_error).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ npo_id: pushed })
    );
  });
});

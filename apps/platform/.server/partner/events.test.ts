import { and, eq, inArray } from "drizzle-orm";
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
const { mint_key } = await import("./keys");
const { emit_event, events_pull, push_events, reversal_get, split_amount } =
  await import("./events");
const { refresh_availability } = await import("./deliver");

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

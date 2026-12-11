import { describe, expect, test, vi } from "vitest";
import { create_db_scope } from "./db-scope";

class FakeDb {
  constructor(readonly id: number) {}
  who() {
    return this.id;
  }
}

function setup() {
  let opened = 0;
  const closes: ReturnType<typeof vi.fn>[] = [];
  const scope = create_db_scope(() => {
    const close = vi.fn(async () => {});
    closes.push(close);
    return { db: new FakeDb(++opened), close };
  });
  const waited: Promise<unknown>[] = [];
  const ctx = { waitUntil: vi.fn((p: Promise<unknown>) => waited.push(p)) };
  return { ...scope, closes, ctx, waited };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe("a db outside a scope", () => {
  /** what db-pool.ts passes on node: one db opened on first read, forgotten
   * once its pool has ended */
  function setup_standalone() {
    let opened = 0;
    const ends: (() => Promise<void>)[] = [];
    const scope = create_db_scope(
      () => ({ db: new FakeDb(1000 + ++opened), close: async () => {} }),
      (release) => {
        const id = ++opened;
        const end = async () => release();
        ends.push(end);
        return { db: new FakeDb(id), close: end };
      }
    );
    const ctx = { waitUntil: vi.fn() };
    return { ...scope, ctx, ends, opened: () => opened };
  }

  test("on workerd, which gets no standalone db, it still throws", () => {
    const { db } = setup();
    expect(() => db.who()).toThrow(
      "db used outside a request: wrap the work in with_db_scope (.server/pg/db.ts)"
    );
  });

  test("on node it opens one db lazily and reuses it", () => {
    const { db, opened } = setup_standalone();
    expect(opened()).toBe(0);
    expect(db.who()).toBe(1);
    expect(db.who()).toBe(1);
    expect(opened()).toBe(1);
  });

  test("once its pool has ended, the next read opens a fresh one", async () => {
    const { db, ends } = setup_standalone();
    expect(db.who()).toBe(1);
    await ends[0]!();
    expect(db.who()).toBe(2);
    expect(ends).toHaveLength(2);
  });

  test("ending a pool twice does not drop the one that replaced it", async () => {
    const { db, ends, opened } = setup_standalone();
    expect(db.who()).toBe(1);
    await ends[0]!();
    expect(db.who()).toBe(2);
    await ends[0]!();
    expect(db.who()).toBe(2);
    expect(opened()).toBe(2);
  });

  test("inside a scope, node still uses the scope's own db", async () => {
    const { db, with_db_scope, ctx, opened } = setup_standalone();
    expect(db.who()).toBe(1);
    const inside = await with_db_scope(ctx, async () => db.who());
    expect(inside).toBe(1002);
    expect(db.who()).toBe(1);
    expect(opened()).toBe(2);
  });
});

describe("request-scoped db", () => {
  test("outside a scope the db refuses with a pointer to the scope helper", () => {
    const { db } = setup();
    expect(() => db.who()).toThrow(/with_db_scope/);
  });

  test("interleaved scopes each see their own db", async () => {
    const { db, with_db_scope, ctx } = setup();
    const seen: number[] = [];
    const run = (delay: number) =>
      with_db_scope(ctx, async () => {
        const before = db.who();
        await new Promise((r) => setTimeout(r, delay));
        seen.push(before, db.who());
      });
    await Promise.all([run(20), run(5)]);
    expect(seen.sort()).toEqual([1, 1, 2, 2]);
  });

  test("the pool closes through waitUntil once the work settles, not before", async () => {
    const { db, with_db_scope, closes, ctx, waited } = setup();
    let release = () => {};
    const work = with_db_scope(ctx, async () => {
      await new Promise<void>((r) => (release = r));
      return db.who();
    });
    await tick();
    expect(closes[0]).not.toHaveBeenCalled();
    release();
    expect(await work).toBe(1);
    await Promise.all(waited);
    expect(ctx.waitUntil).toHaveBeenCalledTimes(1);
    expect(closes[0]).toHaveBeenCalledTimes(1);
  });

  test("a failing request still closes its pool and keeps its error", async () => {
    const { with_db_scope, closes, ctx, waited } = setup();
    await expect(
      with_db_scope(ctx, async () => {
        throw new Error("loader failed");
      })
    ).rejects.toThrow("loader failed");
    await Promise.all(waited);
    expect(closes[0]).toHaveBeenCalledTimes(1);
  });

  test("a streamed response keeps the pool open until its body is read", async () => {
    const { with_db_scope, closes, ctx, waited } = setup();
    const enc = new TextEncoder();
    let finish = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode("shell "));
        finish = () => {
          c.enqueue(enc.encode("deferred"));
          c.close();
        };
      },
    });
    const res = await with_db_scope(
      ctx,
      async () =>
        new Response(body, { status: 201, headers: { "x-test": "kept" } })
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("x-test")).toBe("kept");
    const text = res.text();
    await tick();
    expect(closes[0]).not.toHaveBeenCalled();
    finish();
    expect(await text).toBe("shell deferred");
    await Promise.all(waited);
    expect(closes[0]).toHaveBeenCalledTimes(1);
  });

  test("a cancelled response body still closes the pool", async () => {
    const { with_db_scope, closes, ctx, waited } = setup();
    const body = new ReadableStream({ start() {} });
    const res = await with_db_scope(ctx, async () => new Response(body));
    await res.body?.cancel();
    await Promise.all(waited);
    expect(closes[0]).toHaveBeenCalledTimes(1);
  });
});

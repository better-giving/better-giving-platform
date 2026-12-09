import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  type IBlobObj,
  type IDeps,
  type IOpts,
  required_env,
  run,
  type Store,
} from "./copy-blob-to-r2";

const BUCKETS = { public: "uploads", private: "docs" } as const;

const bytes = (n: number) => new Uint8Array(n).fill(7);

/** both Vercel stores and both R2 buckets as maps, with the two apis the job
 * calls over them. `page` is the listing page size. */
const world = (
  stores: Record<Store, Record<string, number>>,
  page = 2
) => {
  const r2 = new Map<string, Map<string, { size: number; type: string }>>([
    ["uploads", new Map()],
    ["docs", new Map()],
  ]);
  const puts: string[] = [];
  const reads: string[] = [];
  const flight = { now: 0, max: 0 };
  const objs = (s: Store): IBlobObj[] =>
    Object.entries(stores[s]).map(([pathname, size]) => ({
      pathname,
      size,
      url: `https://x.${s}.blob.vercel-storage.com/${pathname}`,
    }));
  const deps: IDeps & { fail_put?: Set<string>; gone?: Set<string> } = {
    list: async (s, cursor) => {
      const all = objs(s);
      const start = cursor ? Number(cursor) : 0;
      const end = start + page;
      return {
        blobs: all.slice(start, end),
        cursor: end < all.length ? String(end) : undefined,
      };
    },
    read: async (s, obj) => {
      reads.push(`${s}:${obj.pathname}`);
      flight.now++;
      flight.max = Math.max(flight.max, flight.now);
      await new Promise((r) => setTimeout(r, 2));
      flight.now--;
      if (deps.gone?.has(obj.pathname)) return null;
      return { bytes: bytes(obj.size), type: "application/pdf" };
    },
    r2_head: async (bucket, key) => r2.get(bucket)?.get(key) ?? null,
    r2_put: async (bucket, key, body) => {
      if (deps.fail_put?.has(key)) throw new Error("R2 put 503");
      puts.push(`${bucket}:${key}`);
      r2.get(bucket)?.set(key, {
        size: body.bytes.byteLength,
        type: body.type,
      });
    },
    log: () => {},
  };
  return { deps, r2, puts, reads, flight };
};

const opts = (over: Partial<IOpts> = {}): IOpts => ({
  apply: true,
  concurrency: 4,
  stores: ["public", "private"],
  skip_prefixes: ["assets/"],
  buckets: { ...BUCKETS },
  ...over,
});

const STORES = {
  public: { "u/a-1.png": 10, "u/b-2.png": 20, "u/c-3.png": 30 },
  private: { "docs/u1/s-1.pdf": 100, "docs/migrated/m-2.pdf": 200 },
};

describe("copy-blob-to-r2", () => {
  it("a dry run lists every page and writes and reads nothing", async () => {
    const w = world(STORES);
    const report = await run(opts({ apply: false }), w.deps);
    expect(report.mode).toBe("dry-run");
    expect(report.stores.public).toMatchObject({
      listed: 3,
      to_copy: 3,
      bytes_to_copy: 60,
      copied: 0,
    });
    expect(report.stores.private).toMatchObject({
      listed: 2,
      to_copy: 2,
      bytes_to_copy: 300,
    });
    expect(w.puts).toEqual([]);
    expect(w.reads).toEqual([]);
  });

  it("copies each store into its own bucket under the pathname", async () => {
    const w = world(STORES);
    const report = await run(opts(), w.deps);
    expect([...(w.r2.get("uploads")?.keys() ?? [])].sort()).toEqual([
      "u/a-1.png",
      "u/b-2.png",
      "u/c-3.png",
    ]);
    // a document never lands in the bucket a public domain serves
    expect([...(w.r2.get("docs")?.keys() ?? [])].sort()).toEqual([
      "docs/migrated/m-2.pdf",
      "docs/u1/s-1.pdf",
    ]);
    expect(w.r2.get("docs")?.get("docs/u1/s-1.pdf")).toEqual({
      size: 100,
      type: "application/pdf",
    });
    expect(report.stores.public?.copied).toBe(3);
    expect(report.stores.private?.bytes_copied).toBe(300);
  });

  it("skips an object already in R2 with the same size, and a rerun copies nothing", async () => {
    const w = world(STORES);
    await run(opts(), w.deps);
    const first = w.puts.length;
    const again = await run(opts(), w.deps);
    expect(w.puts.length).toBe(first);
    expect(again.stores.public).toMatchObject({ skipped: 3, copied: 0 });
    expect(again.stores.private).toMatchObject({ skipped: 2, copied: 0 });
  });

  it("replaces an object whose size differs, and says so", async () => {
    const w = world(STORES);
    w.r2.get("uploads")?.set("u/a-1.png", { size: 3, type: "x" });
    const report = await run(opts({ stores: ["public"] }), w.deps);
    expect(w.r2.get("uploads")?.get("u/a-1.png")?.size).toBe(10);
    expect(report.stores.public).toMatchObject({ copied: 3, replaced: 1 });
  });

  it("a failure is isolated, named with its key, and a rerun copies only that object", async () => {
    const w = world(STORES);
    w.deps.fail_put = new Set(["u/b-2.png"]);
    const first = await run(opts(), w.deps);
    expect(first.stores.public?.copied).toBe(2);
    expect(first.stores.public?.failed).toEqual([
      { store: "public", key: "u/b-2.png", error: "R2 put 503" },
    ]);
    // the other store carried on
    expect(first.stores.private?.copied).toBe(2);

    w.deps.fail_put = undefined;
    const before = w.puts.length;
    const second = await run(opts(), w.deps);
    expect(w.puts.slice(before)).toEqual(["uploads:u/b-2.png"]);
    expect(second.stores.public).toMatchObject({ copied: 1, skipped: 2 });
    expect(second.stores.public?.failed).toEqual([]);
  });

  it("an object gone from Vercel fails on its own", async () => {
    const w = world(STORES);
    w.deps.gone = new Set(["docs/u1/s-1.pdf"]);
    const report = await run(opts(), w.deps);
    expect(report.stores.private?.failed).toEqual([
      {
        store: "private",
        key: "docs/u1/s-1.pdf",
        error: "gone from the Vercel store",
      },
    ]);
    expect(report.stores.private?.copied).toBe(1);
  });

  it("refuses bytes whose length is not the listed size", async () => {
    const w = world({ public: { "u/a.png": 10 }, private: {} });
    const read = w.deps.read;
    w.deps.read = async (s, o) => {
      const b = await read(s, o);
      return b && { ...b, bytes: b.bytes.slice(0, 4) };
    };
    const report = await run(opts({ stores: ["public"] }), w.deps);
    expect(report.stores.public?.failed[0]?.error).toMatch(/read 4 bytes/);
    expect(w.puts).toEqual([]);
  });

  it("leaves a skipped prefix alone", async () => {
    const w = world({
      public: { "assets/x-abc.js": 5, "u/a.png": 10 },
      private: {},
    });
    const report = await run(opts({ stores: ["public"] }), w.deps);
    expect(report.stores.public).toMatchObject({ listed: 2, excluded: 1, copied: 1 });
    expect(w.puts).toEqual(["uploads:u/a.png"]);
  });

  it("keeps copies within the concurrency bound", async () => {
    const many = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`u/f-${i}.png`, 5])
    );
    const w = world({ public: many, private: {} }, 12);
    await run(opts({ stores: ["public"], concurrency: 3 }), w.deps);
    expect(w.flight.max).toBeLessThanOrEqual(3);
    expect(w.flight.max).toBeGreaterThan(1);
    expect(w.puts).toHaveLength(12);
  });

  it("only the selected store's env names are required", () => {
    expect(required_env(["private"])).toEqual([
      "R2_S3_ENDPOINT",
      "R2_S3_ACCESS_KEY_ID",
      "R2_S3_SECRET_ACCESS_KEY",
      "BLOB_PRIVATE_READ_WRITE_TOKEN",
      "R2_DOCS_BUCKET",
    ]);
    expect(required_env(["public"])).toContain("R2_UPLOADS_BUCKET");
    expect(required_env(["public"])).not.toContain("R2_DOCS_BUCKET");
  });

  it("never deletes from Vercel Blob", () => {
    const src = readFileSync(
      new URL("./copy-blob-to-r2.ts", import.meta.url),
      "utf8"
    );
    expect(src).not.toMatch(/\bdel\b|\.delete\(|method:\s*"DELETE"/);
    expect(vi.isMockFunction(run)).toBe(false);
  });
});

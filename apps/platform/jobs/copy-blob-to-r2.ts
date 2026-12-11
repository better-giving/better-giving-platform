import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { get, list } from "@vercel/blob";
import { AwsClient } from "aws4fetch";

/**
 * copies every object in the two Vercel Blob stores into the two R2 buckets the
 * Cloudflare build reads (`.server/blob-store.workers.ts`): the public store
 * into the uploads bucket, the private store (documents) into the docs bucket.
 *
 * the R2 key is the object's pathname, which is exactly the key the storage
 * seam reads (`r2-store.ts` `key_of`: the decoded pathname of the stored url).
 * so a private document, whose reference in the database is its Vercel url, is
 * served from R2 as soon as it is copied, with no database change, and the
 * seam's fall back to Vercel stops being used for it.
 *
 * a public upload is different: the database holds its Vercel url and the
 * browser loads that url directly, never through the seam. copying it puts the
 * bytes where `UPLOADS_PUBLIC_URL/<pathname>` serves them, but the stored url
 * keeps pointing at Vercel until a later, separate rewrite of those rows. this
 * job writes none.
 *
 * nothing is ever deleted from Vercel Blob. a rerun continues where the last
 * run stopped: an object already in R2 with the same size is skipped.
 *
 * ## Running (from Node or bun, never on a Worker)
 *
 * env, names only: `BLOB_READ_WRITE_TOKEN` (public store, read),
 * `BLOB_PRIVATE_READ_WRITE_TOKEN` (private store, read), `R2_S3_ENDPOINT`
 * (`https://<account>.r2.cloudflarestorage.com`), `R2_S3_ACCESS_KEY_ID`,
 * `R2_S3_SECRET_ACCESS_KEY`, `R2_UPLOADS_BUCKET`, `R2_DOCS_BUCKET`. a
 * `--store` that is not selected needs none of its own.
 *
 * 1. dry run, the default: `bun --env-file=<env> jobs/copy-blob-to-r2.ts`.
 *    lists both stores, heads each key in R2, copies nothing; prints counts and
 *    sizes and writes the report.
 * 2. copy: the same with `--apply`.
 *
 * flags: `--store public|private|both` (default both), `--concurrency <n>`
 * (default 4, at most 16), `--skip-prefix <p>` (repeatable; default
 * `assets/`, the build's own content-hashed client assets, which it uploads
 * itself), `--out <file>` (default `dist/blob-copy/<mode>-<time>.json`, an
 * ignored directory).
 */

export type Store = "public" | "private";

export interface IBlobObj {
  pathname: string;
  url: string;
  size: number;
}

export interface IListPage {
  blobs: IBlobObj[];
  /** absent on the last page */
  cursor?: string;
}

export interface IBody {
  bytes: Uint8Array;
  type: string;
}

export interface IDeps {
  list: (store: Store, cursor?: string) => Promise<IListPage>;
  /** the object's bytes, or null when it is gone */
  read: (store: Store, obj: IBlobObj) => Promise<IBody | null>;
  /** the object's size and the headers it will be served with, or null when
   * the key is not there */
  r2_head: (
    bucket: string,
    key: string
  ) => Promise<{
    size: number;
    type?: string | null;
    disposition?: string | null;
  } | null>;
  r2_put: (
    bucket: string,
    key: string,
    body: IBody
  ) => Promise<void>;
  log: (line: string) => void;
}

export interface IOpts {
  apply: boolean;
  concurrency: number;
  stores: Store[];
  skip_prefixes: string[];
  buckets: Record<Store, string>;
}

export interface IFailure {
  store: Store;
  key: string;
  error: string;
}

export interface IStoreReport {
  listed: number;
  /** under a skipped prefix */
  excluded: number;
  /** already in R2 with the same size */
  skipped: number;
  /** a dry run: would be copied */
  to_copy: number;
  copied: number;
  /** copied over a key that held a different size */
  replaced: number;
  failed: IFailure[];
  bytes_to_copy: number;
  bytes_copied: number;
}

export interface IReport {
  mode: "dry-run" | "apply";
  stores: Partial<Record<Store, IStoreReport>>;
}

const empty = (): IStoreReport => ({
  listed: 0,
  excluded: 0,
  skipped: 0,
  to_copy: 0,
  copied: 0,
  replaced: 0,
  failed: [],
  bytes_to_copy: 0,
  bytes_copied: 0,
});

/** runs `fn` over `items`, at most `limit` at once. `fn` never throws */
async function pool<T>(items: T[], limit: number, fn: (t: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++] as T);
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
}

const ATTACHMENT = "attachment";
const is_svg = (type: string | null | undefined) =>
  !!type?.toLowerCase().startsWith("image/svg");

const message = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

async function copy_one(
  store: Store,
  obj: IBlobObj,
  opts: IOpts,
  deps: IDeps,
  rep: IStoreReport
) {
  const bucket = opts.buckets[store];
  const key = obj.pathname;
  try {
    const there = await deps.r2_head(bucket, key);
    // an svg opened at its own url would run its script on the uploads origin,
    // so a copy that went out without `attachment` is redone, same size or not
    const unprotected_svg =
      !!there &&
      store === "public" &&
      is_svg(there.type) &&
      !there.disposition?.toLowerCase().startsWith(ATTACHMENT);
    if (there && there.size === obj.size && !unprotected_svg) {
      rep.skipped++;
      return;
    }
    if (!opts.apply) {
      rep.to_copy++;
      rep.bytes_to_copy += obj.size;
      return;
    }
    const body = await deps.read(store, obj);
    if (!body) throw new Error("gone from the Vercel store");
    if (body.bytes.byteLength !== obj.size) {
      throw new Error(
        `read ${body.bytes.byteLength} bytes, the store lists ${obj.size}`
      );
    }
    await deps.r2_put(bucket, key, body);
    // the copy counts once R2 reports the size it was sent
    const after = await deps.r2_head(bucket, key);
    if (after?.size !== obj.size) {
      throw new Error(`R2 holds ${after?.size ?? "nothing"} after the put`);
    }
    rep.copied++;
    rep.bytes_copied += obj.size;
    if (there) rep.replaced++;
  } catch (err) {
    rep.failed.push({ store, key, error: message(err) });
    deps.log(`failed ${store} ${key}: ${message(err)}`);
  }
}

export async function run(opts: IOpts, deps: IDeps): Promise<IReport> {
  const report: IReport = {
    mode: opts.apply ? "apply" : "dry-run",
    stores: {},
  };
  for (const store of opts.stores) {
    const rep = (report.stores[store] = empty());
    let cursor: string | undefined;
    do {
      const page = await deps.list(store, cursor);
      cursor = page.cursor;
      const todo: IBlobObj[] = [];
      for (const obj of page.blobs) {
        rep.listed++;
        if (opts.skip_prefixes.some((p) => obj.pathname.startsWith(p))) {
          rep.excluded++;
        } else {
          todo.push(obj);
        }
      }
      await pool(todo, opts.concurrency, (obj) =>
        copy_one(store, obj, opts, deps, rep)
      );
      deps.log(
        `${store}: ${rep.listed} listed, ${rep.copied + rep.to_copy} ${opts.apply ? "copied" : "to copy"}, ${rep.skipped} already there, ${rep.failed.length} failed`
      );
    } while (cursor);
  }
  return report;
}

// the real stores

const TRIES = 3;

/** retries a network call that failed or answered 5xx; any other answer is
 * returned for the caller to read */
async function with_retry(call: () => Promise<Response>): Promise<Response> {
  let last: unknown;
  for (let i = 0; i < TRIES; i++) {
    try {
      const res = await call();
      if (res.status < 500) return res;
      last = new Error(`status ${res.status}`);
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, 500 * 2 ** i));
  }
  throw last;
}

export function real_deps(env: NodeJS.ProcessEnv, log: IDeps["log"]): IDeps {
  const token = (store: Store) =>
    store === "public"
      ? env.BLOB_READ_WRITE_TOKEN
      : env.BLOB_PRIVATE_READ_WRITE_TOKEN;
  const client = new AwsClient({
    accessKeyId: env.R2_S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: env.R2_S3_SECRET_ACCESS_KEY ?? "",
    service: "s3",
    region: "auto",
  });
  const object_url = (bucket: string, key: string) =>
    `${(env.R2_S3_ENDPOINT ?? "").replace(/\/+$/, "")}/${bucket}/${key
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`;
  return {
    list: async (store, cursor) => {
      const page = await list({ token: token(store), cursor, limit: 1000 });
      return {
        blobs: page.blobs.map((b) => ({
          pathname: b.pathname,
          url: b.url,
          size: b.size,
        })),
        cursor: page.hasMore ? page.cursor : undefined,
      };
    },
    read: async (store, obj) => {
      if (store === "private") {
        const r = await get(obj.url, {
          access: "private",
          token: token(store),
        });
        if (r?.statusCode !== 200) return null;
        return {
          bytes: new Uint8Array(await new Response(r.stream).arrayBuffer()),
          type: r.blob.contentType,
        };
      }
      const res = await with_retry(() => fetch(obj.url, { redirect: "error" }));
      if (!res.ok) return null;
      return {
        bytes: new Uint8Array(await res.arrayBuffer()),
        type: res.headers.get("content-type") ?? "application/octet-stream",
      };
    },
    r2_head: async (bucket, key) => {
      const res = await with_retry(() =>
        client.fetch(object_url(bucket, key), { method: "HEAD" })
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`R2 head ${res.status}`);
      return {
        size: Number(res.headers.get("content-length")),
        type: res.headers.get("content-type"),
        disposition: res.headers.get("content-disposition"),
      };
    },
    r2_put: async (bucket, key, body) => {
      const res = await with_retry(() =>
        client.fetch(object_url(bucket, key), {
          method: "PUT",
          headers: {
            "content-type": body.type,
            // the same download-only rule r2-store.ts gives a public svg
            ...(is_svg(body.type) && { "content-disposition": ATTACHMENT }),
          },
          body: new Blob([body.bytes as BlobPart]),
        })
      );
      if (!res.ok) throw new Error(`R2 put ${res.status}`);
    },
    log,
  };
}

// command line

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
};
const args = (name: string) =>
  process.argv.flatMap((a, i) =>
    a === name ? [process.argv[i + 1] as string] : []
  );

/** `--concurrency`: a whole number from 1 to 16, default 4. anything else is an
 * error, not a clamp: a NaN would start no workers and report a clean run */
export function parse_concurrency(raw: string | undefined): number {
  if (raw === undefined) return 4;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 16) {
    throw new Error("--concurrency is a whole number from 1 to 16");
  }
  return n;
}

/** the env names a run needs, for the selected stores */
export const required_env = (stores: Store[]) => [
  "R2_S3_ENDPOINT",
  "R2_S3_ACCESS_KEY_ID",
  "R2_S3_SECRET_ACCESS_KEY",
  ...stores.flatMap((s) =>
    s === "public"
      ? ["BLOB_READ_WRITE_TOKEN", "R2_UPLOADS_BUCKET"]
      : ["BLOB_PRIVATE_READ_WRITE_TOKEN", "R2_DOCS_BUCKET"]
  ),
];

if (import.meta.main) {
  const which = arg("--store") ?? "both";
  if (!["public", "private", "both"].includes(which)) {
    throw new Error("--store is public, private or both");
  }
  const stores: Store[] = which === "both" ? ["public", "private"] : [which as Store];
  const missing = required_env(stores).filter((n) => !process.env[n]);
  if (missing.length) throw new Error(`not set: ${missing.join(", ")}`);

  const apply = process.argv.includes("--apply");
  const concurrency = parse_concurrency(arg("--concurrency"));
  const skips = args("--skip-prefix");
  const log = (l: string) => console.info(l);

  const report = await run(
    {
      apply,
      concurrency,
      stores,
      skip_prefixes: skips.length ? skips : ["assets/"],
      buckets: {
        public: process.env.R2_UPLOADS_BUCKET ?? "",
        private: process.env.R2_DOCS_BUCKET ?? "",
      },
    },
    real_deps(process.env, log)
  );

  const out = resolve(
    arg("--out") ??
      resolve(
        import.meta.dirname,
        `../dist/blob-copy/${report.mode}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`
      )
  );
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  for (const [store, r] of Object.entries(report.stores)) {
    log(
      `${store}: ${r.listed} listed, ${r.excluded} excluded, ${r.skipped} skipped, ${apply ? `${r.copied} copied (${r.bytes_copied} bytes), ${r.replaced} replaced` : `${r.to_copy} to copy (${r.bytes_to_copy} bytes)`}, ${r.failed.length} failed`
    );
  }
  log(`report: ${out}`);
  process.exit(Object.values(report.stores).some((r) => r.failed.length) ? 1 : 0);
}

import { del, get, put } from "@vercel/blob";
import { AwsClient } from "aws4fetch";
import { blob as blob_env, blob_private, r2_s3 } from "./env";

// the storage backend `blob-upload.ts` writes through: vercel blob here, the
// r2 binding in `blob-store.workers.ts`. the cloudflare build swaps this
// module for that one (plugins/workers-swaps.ts), so both export the same
// names, and every import of it spells the specifier `$/blob-store`.

export interface IStored {
  url: string;
}

/** a private document read that found the file */
export interface IDocRead {
  statusCode: 200;
  stream: ReadableStream<Uint8Array>;
  blob: { contentType: string };
}

/** whether a stored reference is one the cloudflare build wrote: an `r2:`
 * private document. this build only reads it back, so a rollback keeps
 * documents uploaded while the worker was live. */
export const owns_ref = (ref: URL): boolean =>
  ref.protocol === "r2:" && ref.hostname === "private";

/** stores a checked public file; `path` is the full pathname, `type` is what
 * `sniff` confirmed */
export const put_public = (
  path: string,
  file: Blob,
  type: string
): Promise<IStored> =>
  put(path, file, {
    access: "public",
    // otherwise put derives it from the name's extension; `type` is what the
    // bytes were checked to be
    contentType: type,
    // the two together are what stop one upload from overwriting another's —
    // the caller's filename is not unique and is not ours to trust
    addRandomSuffix: true,
    allowOverwrite: false,
    token: blob_env.read_write_token,
  });

/** stores a checked document in the private store. the url it returns opens
 * nothing without the store's token — `get_private` is how it is read. */
export const put_private = (
  path: string,
  file: Blob,
  type: string
): Promise<IStored> =>
  put(path, file, {
    access: "private",
    contentType: type,
    addRandomSuffix: true,
    allowOverwrite: false,
    token: blob_private.read_write_token,
  });

/** a document of the cloudflare build's private bucket, read over its S3 api
 * with R2's own credentials, which go nowhere else. null when any setting is
 * missing or the object is not there. */
export const read_r2_private = async (
  ref: string,
  cfg: Partial<Record<keyof typeof r2_s3, string>> = r2_s3,
  http: typeof fetch = fetch
): Promise<IDocRead | null> => {
  const { endpoint, access_key_id, secret_access_key, docs_bucket } = cfg;
  if (!endpoint || !access_key_id || !secret_access_key || !docs_bucket) {
    return null;
  }
  const key = decodeURIComponent(new URL(ref).pathname.replace(/^\//, ""));
  const url = `${endpoint.replace(/\/+$/, "")}/${docs_bucket}/${key
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
  const client = new AwsClient({
    accessKeyId: access_key_id,
    secretAccessKey: secret_access_key,
    service: "s3",
    region: "auto",
  });
  const signed = await client.sign(url, { method: "GET", redirect: "error" });
  const r = await http(signed).catch((err: unknown) => {
    console.error(`r2 document read failed: ${key}`, err);
    return null;
  });
  if (!r) return null;
  if (!r.ok || !r.body) {
    // only a 404 is a document that is gone; a 403 or 5xx is a settings or
    // outage problem the log must show, and the body is not held open
    if (r.status !== 404) {
      console.error(`r2 document read failed: ${key} (${r.status})`);
    }
    await r.body?.cancel();
    return null;
  }
  return {
    statusCode: 200,
    stream: r.body,
    blob: {
      contentType: r.headers.get("content-type") ?? "application/octet-stream",
    },
  };
};

/** a document's bytes from the private store, or null when it is gone */
export const get_private = async (ref: string): Promise<IDocRead | null> => {
  // the scheme is case-insensitive: a mixed-case ref must not fall through to
  // the vercel read, which sends its token to the url
  if (/^r2:/i.test(ref)) {
    return owns_ref(new URL(ref)) ? read_r2_private(ref) : null;
  }
  const r = await get(ref, {
    access: "private",
    token: blob_private.read_write_token,
  });
  return r?.statusCode === 200 ? r : null;
};

/** removes a stored public upload */
export const del_public = (url: string): Promise<void> =>
  del(url, { token: blob_env.read_write_token });

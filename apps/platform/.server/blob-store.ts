import { del, get, put } from "@vercel/blob";
import { blob as blob_env, blob_private } from "./env";

// the storage backend `blob-upload.ts` writes through: vercel blob here, the
// r2 binding in `blob-store.workers.ts`. the cloudflare build swaps this
// module for that one (vite.config.ts WORKERS_SWAPS), so both export the same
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

/** whether a stored reference is one this backend wrote itself, beyond the
 * store urls `doc_source` already knows. vercel blob refs are https urls. */
export const owns_ref = (_ref: URL): boolean => false;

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

/** a document's bytes from the private store, or null when it is gone */
export const get_private = async (ref: string): Promise<IDocRead | null> => {
  const r = await get(ref, {
    access: "private",
    token: blob_private.read_write_token,
  });
  return r?.statusCode === 200 ? r : null;
};

/** removes a stored public upload */
export const del_public = (url: string): Promise<void> =>
  del(url, { token: blob_env.read_write_token });

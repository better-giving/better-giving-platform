import { worker_bindings } from "./cloudflare";
import { blob, blob_private } from "./env";
import { r2_store } from "./r2-store";

// the storage backend `blob-upload.ts` writes through: uploads live in the
// UPLOADS_BUCKET r2 binding and private documents in DOCS_BUCKET. a document
// stored before the move to r2 is still read from the vercel blob private
// store with BLOB_PRIVATE_READ_WRITE_TOKEN (r2-store.ts), until the copy job
// (jobs/copy-blob-to-r2.ts) has moved them all.

export interface IStored {
  url: string;
}

/** a private document read that found the file */
export interface IDocRead {
  statusCode: 200;
  stream: ReadableStream<Uint8Array>;
  blob: { contentType: string };
}

/** a bucket binding, looked up on use: a script outside workerd can import
 * this module, and only an upload or a read there fails, saying why */
const bucket = (name: "UPLOADS_BUCKET" | "DOCS_BUCKET") => {
  const bound = worker_bindings()?.[name];
  if (!bound) throw new Error(`${name} is only bound inside the worker`);
  return bound;
};

const store = r2_store({
  public_bucket: () => bucket("UPLOADS_BUCKET"),
  private_bucket: () => bucket("DOCS_BUCKET"),
  public_base: () => blob.public_base_url,
  legacy_token: () => blob_private.read_write_token,
});

export const { owns_ref, put_public, put_private, get_private, del_public } =
  store;

import { worker_bindings } from "./cloudflare";
import { blob } from "./env";
import { r2_store } from "./r2-store";

// User uploads and private documents use separate buckets. Only the uploads
// bucket has a public origin.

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
});

export const { owns_ref, put_public, put_private, get_private, del_public } =
  store;

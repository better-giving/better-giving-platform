import { env } from "cloudflare:workers";
import { blob, blob_private } from "./env";
import { r2_store } from "./r2-store";

// the cloudflare build's `blob-store` (vite.config.ts WORKERS_SWAPS): uploads
// live in the UPLOADS_BUCKET r2 binding and private documents in DOCS_BUCKET.
const store = r2_store({
  public_bucket: () => env.UPLOADS_BUCKET,
  private_bucket: () => env.DOCS_BUCKET,
  public_base: () => blob.public_base_url,
  legacy_token: () => blob_private.read_write_token,
});

export const { owns_ref, put_public, put_private, get_private, del_public } =
  store;
export type { IDocRead, IStored } from "./blob-store";

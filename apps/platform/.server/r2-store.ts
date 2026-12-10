import type { IDocRead, IStored } from "./blob-store";

// the r2 side of `blob-store`, with the bucket handed in so a test can pass a
// fake. `blob-store.workers.ts` is the one place that reaches the real binding.

/** the part of workerd's R2Bucket this module calls; the workers runtime types
 * are not loaded in this project (`.server/cloudflare.ts` says why) */
export interface IR2Bucket {
  get(key: string): Promise<{
    body: ReadableStream<Uint8Array>;
    httpMetadata?: { contentType?: string };
  } | null>;
  put(
    key: string,
    value: Blob,
    options?: {
      httpMetadata?: { contentType?: string; contentDisposition?: string };
      onlyIf?: { etagDoesNotMatch?: string };
    }
  ): Promise<unknown | null>;
  delete(key: string): Promise<void>;
}

export interface IR2Deps {
  /** uploads anyone may open by url: the bucket behind `public_base`. never
   * holds a document, so a public domain on it exposes nothing private. */
  public_bucket: () => IR2Bucket;
  /** documents, read only through `/api/docs`'s access check: a bucket with no
   * public domain */
  private_bucket: () => IR2Bucket;
  /** the public origin `public_bucket` is served from, with no path */
  public_base: () => string | undefined;
  /** the private vercel store's token, for documents not yet copied */
  legacy_token: () => string | undefined;
  fetch?: typeof fetch;
}

/** where a private document reference points. the host is a label, not a
 * server: the bytes are in the bucket, behind `/api/docs`'s access check. */
const PRIVATE_REF = "r2://private/";

/** a bare origin: no path, query, hash or credentials to end up in a stored url */
const is_origin = (base: string) => {
  try {
    const u = new URL(base);
    return u.pathname === "/" && !u.search && !u.hash && !u.username;
  } catch {
    return false;
  }
};

/** the host of a usable `UPLOADS_PUBLIC_URL` (an https bare origin), or
 * undefined: what a stored public url's host must equal to be ours */
export const public_host = (base: string | undefined) =>
  base?.startsWith("https://") && is_origin(base)
    ? new URL(base).host
    : undefined;

const key_of = (ref: string) =>
  decodeURIComponent(new URL(ref).pathname.replace(/^\//, ""));

/** the caller's name with a random suffix before the extension: the filename is
 * not unique and not ours to trust, the same reason vercel blob adds one */
const suffixed = (path: string) => {
  const dot = path.lastIndexOf(".");
  const at = dot > path.lastIndexOf("/") ? dot : path.length;
  const rand = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
  return `${path.slice(0, at)}-${rand}${path.slice(at)}`;
};

export const r2_store = (deps: IR2Deps) => {
  const http = deps.fetch ?? fetch;

  const put = async (
    bucket: IR2Bucket,
    key: string,
    file: Blob,
    type: string
  ) => {
    // never replace an object: a miss on the condition returns null
    const stored = await bucket.put(key, file, {
      // an svg opened at its own url would run its script on the uploads
      // origin; vercel blob forced a download, so keep that
      httpMetadata: {
        contentType: type,
        ...(type.startsWith("image/svg") && {
          contentDisposition: "attachment",
        }),
      },
      onlyIf: { etagDoesNotMatch: "*" },
    });
    if (stored === null) throw new Error("upload would overwrite a file");
  };

  return {
    owns_ref: (ref: URL) =>
      ref.protocol === "r2:" && ref.hostname === "private",

    put_public: async (
      path: string,
      file: Blob,
      type: string
    ): Promise<IStored> => {
      const base = deps.public_base();
      // an origin, not a placeholder or a path: the stored url is base + key
      if (!base?.startsWith("https://") || !is_origin(base)) {
        throw new Error("UPLOADS_PUBLIC_URL is not set to an https origin");
      }
      const key = suffixed(path);
      await put(deps.public_bucket(), key, file, type);
      const encoded = key.split("/").map(encodeURIComponent).join("/");
      return { url: `${base.replace(/\/$/, "")}/${encoded}` };
    },

    put_private: async (
      path: string,
      file: Blob,
      type: string
    ): Promise<IStored> => {
      const key = suffixed(path);
      await put(deps.private_bucket(), key, file, type);
      return {
        url: `${PRIVATE_REF}${key.split("/").map(encodeURIComponent).join("/")}`,
      };
    },

    /** the bucket first; a vercel store url the copy has not reached yet is read
     * from the store it came from. the bucket key of a copied file is the url's
     * pathname, so the same lookup serves both reference shapes. */
    get_private: async (ref: string): Promise<IDocRead | null> => {
      const hit = await deps.private_bucket().get(key_of(ref));
      if (hit) {
        return {
          statusCode: 200,
          stream: hit.body,
          blob: {
            contentType:
              hit.httpMetadata?.contentType ?? "application/octet-stream",
          },
        };
      }
      const token = deps.legacy_token();
      // the token goes only to a vercel private blob store host, whoever the
      // caller is. `doc_source` has already pinned the exact store.
      const on_vercel_blob = (() => {
        try {
          const u = new URL(ref);
          return (
            u.protocol === "https:" &&
            u.hostname.endsWith(".private.blob.vercel-storage.com")
          );
        } catch {
          return false;
        }
      })();
      if (!on_vercel_blob || !token) return null;
      // `redirect: "error"`: the token goes to the store url and nowhere else
      const r = await http(ref, {
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
      });
      if (!r.ok || !r.body) return null;
      return {
        statusCode: 200,
        stream: r.body,
        blob: {
          contentType:
            r.headers.get("content-type") ?? "application/octet-stream",
        },
      };
    },

    del_public: (url: string) => deps.public_bucket().delete(key_of(url)),
  };
};

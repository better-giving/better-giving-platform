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
      httpMetadata?: { contentType?: string };
      onlyIf?: { etagDoesNotMatch?: string };
    }
  ): Promise<unknown | null>;
  delete(key: string): Promise<void>;
}

export interface IR2Deps {
  bucket: () => IR2Bucket;
  /** the public origin objects under `u/` are served from */
  public_base: () => string | undefined;
  /** the private vercel store's token, for documents not yet copied */
  legacy_token: () => string | undefined;
  fetch?: typeof fetch;
}

/** where a private document reference points. the host is a label, not a
 * server: the bytes are in the bucket, behind `/api/docs`'s access check. */
const PRIVATE_REF = "r2://private/";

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

  const put = async (key: string, file: Blob, type: string) => {
    // never replace an object: a miss on the condition returns null
    const stored = await deps.bucket().put(key, file, {
      httpMetadata: { contentType: type },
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
      if (!base) throw new Error("UPLOADS_PUBLIC_URL is not set");
      const key = suffixed(path);
      await put(key, file, type);
      const encoded = key.split("/").map(encodeURIComponent).join("/");
      return { url: `${base.replace(/\/$/, "")}/${encoded}` };
    },

    put_private: async (
      path: string,
      file: Blob,
      type: string
    ): Promise<IStored> => {
      const key = suffixed(path);
      await put(key, file, type);
      return {
        url: `${PRIVATE_REF}${key.split("/").map(encodeURIComponent).join("/")}`,
      };
    },

    /** the bucket first; a vercel store url the copy has not reached yet is read
     * from the store it came from. the bucket key of a copied file is the url's
     * pathname, so the same lookup serves both reference shapes. */
    get_private: async (ref: string): Promise<IDocRead | null> => {
      const hit = await deps.bucket().get(key_of(ref));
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
      if (!ref.startsWith("https:") || !token) return null;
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

    del_public: (url: string) => deps.bucket().delete(key_of(url)),
  };
};

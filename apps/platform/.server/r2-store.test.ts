import { describe, expect, test, vi } from "vitest";
import { type IR2Bucket, r2_store } from "./r2-store";

const fake_bucket = () => {
  const objects = new Map<string, { body: Blob; type?: string }>();
  const bucket: IR2Bucket = {
    async get(key) {
      const o = objects.get(key);
      if (!o) return null;
      return {
        body: o.body.stream() as ReadableStream<Uint8Array>,
        httpMetadata: { contentType: o.type },
      };
    },
    async put(key, value, options) {
      if (options?.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) {
        return null;
      }
      objects.set(key, {
        body: value,
        type: options?.httpMetadata?.contentType,
      });
      return {};
    },
    async delete(key) {
      objects.delete(key);
    },
  };
  return { bucket, objects };
};

const text_of = async (s: ReadableStream<Uint8Array>) => new Response(s).text();

const VERCEL_REF =
  "https://abc.private.blob.vercel-storage.com/docs/u/a-xyz.png";

const setup = (
  over: { token?: string; fetch?: typeof fetch; base?: string } = {}
) => {
  const pub = fake_bucket();
  const priv = fake_bucket();
  const store = r2_store({
    public_bucket: () => pub.bucket,
    private_bucket: () => priv.bucket,
    public_base: () => over.base ?? "https://uploads.example.org",
    legacy_token: () => over.token,
    fetch: over.fetch,
  });
  return { store, pub: pub.objects, priv: priv.objects };
};

describe("r2 store", () => {
  test("an svg is stored as a download so its script cannot run on the uploads origin", async () => {
    const put = vi.fn(async () => ({}));
    const bucket: IR2Bucket = { ...fake_bucket().bucket, put };
    const store = r2_store({
      public_bucket: () => bucket,
      private_bucket: () => bucket,
      public_base: () => "https://uploads.example.org",
      legacy_token: () => undefined,
    });
    await store.put_public("u/a.svg", new Blob(["<svg/>"]), "image/svg+xml");
    await store.put_public("u/a.png", new Blob(["x"]), "image/png");
    const meta = (i: number) =>
      (
        put.mock.calls[i] as unknown as [string, Blob, { httpMetadata: object }]
      )[2].httpMetadata;
    expect(meta(0)).toMatchObject({ contentDisposition: "attachment" });
    expect(meta(1)).not.toHaveProperty("contentDisposition");
  });

  test("a public upload lands in the public bucket with a unique name and a public url", async () => {
    const { store, pub, priv } = setup();
    const a = await store.put_public(
      "u/logo.png",
      new Blob(["a"]),
      "image/png"
    );
    const b = await store.put_public(
      "u/logo.png",
      new Blob(["b"]),
      "image/png"
    );
    expect(a.url).toMatch(
      /^https:\/\/uploads\.example\.org\/u\/logo-[0-9a-f]{16}\.png$/
    );
    expect(a.url).not.toBe(b.url);
    expect(pub.size).toBe(2);
    expect(priv.size).toBe(0);
  });

  test.each([
    undefined,
    "",
    "placeholder",
    "http://x.test",
    "https://x.test/uploads",
    "https://x.test/?v=1",
    "https://u:p@x.test",
  ])(
    "a public upload fails clearly unless the public base is an https origin (%s)",
    async (base) => {
      const { bucket } = fake_bucket();
      const store = r2_store({
        public_bucket: () => bucket,
        private_bucket: () => bucket,
        public_base: () => base,
        legacy_token: () => undefined,
      });
      await expect(
        store.put_public("u/a.png", new Blob(["a"]), "image/png")
      ).rejects.toThrow("UPLOADS_PUBLIC_URL");
    }
  );

  test("a private document goes to the private bucket only, with an r2 reference, and reads back", async () => {
    const { store, pub, priv } = setup();
    const { url } = await store.put_private(
      "docs/user 1/statement.pdf",
      new Blob(["pdf bytes"]),
      "application/pdf"
    );
    expect(url).toMatch(
      /^r2:\/\/private\/docs\/user%201\/statement-[0-9a-f]{16}\.pdf$/
    );
    expect(priv.size).toBe(1);
    expect(pub.size).toBe(0);
    expect(store.owns_ref(new URL(url))).toBe(true);
    expect(
      store.owns_ref(new URL("https://x.private.blob.vercel-storage.com/a"))
    ).toBe(false);
    const r = await store.get_private(url);
    expect(r?.statusCode).toBe(200);
    expect(r?.blob.contentType).toBe("application/pdf");
    expect(await text_of(r!.stream)).toBe("pdf bytes");
  });

  test("a document is never read out of the public bucket", async () => {
    const { store, pub } = setup();
    pub.set("docs/u/x.pdf", {
      body: new Blob(["leak"]),
      type: "application/pdf",
    });
    expect(await store.get_private("r2://private/docs/u/x.pdf")).toBeNull();
  });

  test("an r2 reference with no object reads as a miss, with no network call", async () => {
    const fetch_spy = vi.fn();
    const { store } = setup({ token: "t", fetch: fetch_spy as never });
    expect(await store.get_private("r2://private/docs/u/gone.pdf")).toBeNull();
    expect(fetch_spy).not.toHaveBeenCalled();
  });

  test("a vercel url not copied yet falls back to the old store with its token", async () => {
    const fetch_spy = vi.fn(
      async () =>
        new Response("old bytes", { headers: { "content-type": "image/png" } })
    );
    const { store } = setup({ token: "tok", fetch: fetch_spy as never });
    const r = await store.get_private(VERCEL_REF);
    expect(await text_of(r!.stream)).toBe("old bytes");
    expect(r?.blob.contentType).toBe("image/png");
    expect(fetch_spy).toHaveBeenCalledWith(VERCEL_REF, {
      headers: { authorization: "Bearer tok" },
      redirect: "error",
    });
  });

  test("the old store's token goes only to a vercel blob host", async () => {
    const fetch_spy = vi.fn();
    const { store } = setup({ token: "tok", fetch: fetch_spy as never });
    expect(
      await store.get_private("https://evil.example.com/docs/u/a.png")
    ).toBeNull();
    expect(fetch_spy).not.toHaveBeenCalled();
  });

  test("a copied file is read from the bucket by the url's pathname, not the old store", async () => {
    const fetch_spy = vi.fn();
    const { store, priv } = setup({ token: "tok", fetch: fetch_spy as never });
    priv.set("docs/u/a-xyz.png", {
      body: new Blob(["copied"]),
      type: "image/png",
    });
    const r = await store.get_private(VERCEL_REF);
    expect(await text_of(r!.stream)).toBe("copied");
    expect(fetch_spy).not.toHaveBeenCalled();
  });

  test("the fallback is a miss when the old store refuses or no token is set", async () => {
    const refused = vi.fn(async () => new Response("no", { status: 404 }));
    const a = setup({ token: "t", fetch: refused as never });
    expect(await a.store.get_private(VERCEL_REF)).toBeNull();
    const none = setup();
    expect(await none.store.get_private(VERCEL_REF)).toBeNull();
  });

  test("discarding removes the public upload by its url", async () => {
    const { store, pub } = setup();
    const { url } = await store.put_public(
      "u/a.png",
      new Blob(["a"]),
      "image/png"
    );
    await store.del_public(url);
    expect(pub.size).toBe(0);
  });
});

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

const COPIED = "https://old.example/docs/u/a-xyz.png";

const setup = (over: { base?: string } = {}) => {
  const pub = fake_bucket();
  const priv = fake_bucket();
  const store = r2_store({
    public_bucket: () => pub.bucket,
    private_bucket: () => priv.bucket,
    public_base: () => over.base ?? "https://uploads.example.org",
  });
  return { store, pub: pub.objects, priv: priv.objects };
};

describe("r2 store", () => {
  test("a public upload sets immutable cacheControl while preserving contentType and svg attachment", async () => {
    const put = vi.fn(async () => ({}));
    const bucket: IR2Bucket = { ...fake_bucket().bucket, put };
    const store = r2_store({
      public_bucket: () => bucket,
      private_bucket: () => bucket,
      public_base: () => "https://uploads.example.org",
    });
    await store.put_public("u/a.svg", new Blob(["<svg/>"]), "image/svg+xml");
    await store.put_public("u/a.png", new Blob(["x"]), "image/png");
    await store.put_private("docs/u/a.pdf", new Blob(["p"]), "application/pdf");
    const meta = (i: number) =>
      (
        put.mock.calls[i] as unknown as [string, Blob, { httpMetadata: object }]
      )[2].httpMetadata;
    expect(meta(0)).toStrictEqual({
      contentType: "image/svg+xml",
      cacheControl: "public, max-age=31536000, immutable",
      contentDisposition: "attachment",
    });
    expect(meta(1)).toStrictEqual({
      contentType: "image/png",
      cacheControl: "public, max-age=31536000, immutable",
    });
    expect(meta(2)).toStrictEqual({
      contentType: "application/pdf",
    });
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
    expect(store.owns_ref(new URL("https://old.example/a"))).toBe(false);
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

  test.each([COPIED, "r2://private/docs/u/gone.pdf"])(
    "a missing key returns null without a network request for %s",
    async (ref) => {
      vi.stubGlobal("fetch", vi.fn());
      try {
        expect(await setup().store.get_private(ref)).toBeNull();
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  test("a copied file is read using the complete suffixed pathname", async () => {
    const { store, priv } = setup();
    priv.set("docs/u/a-xyz.png", {
      body: new Blob(["copied"]),
      type: "image/png",
    });
    const r = await store.get_private(COPIED);
    expect(await text_of(r!.stream)).toBe("copied");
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const blob = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  del: vi.fn(),
}));
vi.mock("@vercel/blob", () => blob);

const { parse_concurrency, real_deps, run } = await import(
  "./copy-blob-to-r2"
);

const env = {
  BLOB_READ_WRITE_TOKEN: "pub-token",
  BLOB_PRIVATE_READ_WRITE_TOKEN: "priv-token",
  R2_S3_ENDPOINT: "https://acct.r2.cloudflarestorage.com/",
  R2_S3_ACCESS_KEY_ID: "id",
  R2_S3_SECRET_ACCESS_KEY: "secret",
} as unknown as NodeJS.ProcessEnv;

interface ICall {
  method: string;
  url: string;
  type: string | null;
  disposition: string | null;
  auth: string | null;
}

/** a stand-in for the network: the vercel public url and R2, nothing else */
const network = () => {
  const calls: ICall[] = [];
  const r2 = new Map<string, number>();
  /** the headers each stored object is served with */
  const served = new Map<string, { type: string; disposition?: string }>();
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    // aws4fetch hands fetch a signed Request; the public read hands it a url
    const req = input instanceof Request ? input : undefined;
    const url = String(req ? req.url : input);
    const method = (req?.method ?? init?.method ?? "GET").toUpperCase();
    const headers = new Headers(req?.headers ?? init?.headers);
    calls.push({
      method,
      url,
      type: headers.get("content-type"),
      disposition: headers.get("content-disposition"),
      auth: headers.get("authorization"),
    });
    if (url.includes(".public.blob.vercel-storage.com")) {
      return new Response(new Uint8Array(10), {
        headers: {
          "content-type": url.endsWith(".svg") ? "image/svg+xml" : "image/png",
        },
      });
    }
    const key = new URL(url).pathname;
    if (method === "HEAD") {
      const size = r2.get(key);
      const meta = served.get(key);
      return size === undefined
        ? new Response(null, { status: 404 })
        : new Response(null, {
            headers: {
              "content-length": String(size),
              ...(meta && { "content-type": meta.type }),
              ...(meta?.disposition && {
                "content-disposition": meta.disposition,
              }),
            },
          });
    }
    if (method === "PUT") {
      const body = req ? await req.arrayBuffer() : await new Response(init?.body).arrayBuffer();
      r2.set(key, body.byteLength);
      served.set(key, {
        type: headers.get("content-type") ?? "",
        disposition: headers.get("content-disposition") ?? undefined,
      });
      return new Response(null, { status: 200 });
    }
    return new Response("unexpected", { status: 500 });
  });
  return { calls, r2, served, spy };
};

beforeEach(() => {
  vi.clearAllMocks();
  blob.list.mockImplementation(async ({ token }: { token: string }) => ({
    blobs:
      token === "pub-token"
        ? [
            {
              pathname: "u/a b.png",
              url: "https://x.public.blob.vercel-storage.com/u/a%20b.png",
              size: 10,
            },
          ]
        : [
            {
              pathname: "docs/u1/s.pdf",
              url: "https://x.private.blob.vercel-storage.com/docs/u1/s.pdf",
              size: 4,
            },
          ],
    hasMore: false,
  }));
  blob.get.mockResolvedValue({
    statusCode: 200,
    stream: new Response(new Uint8Array(4)).body,
    blob: { contentType: "application/pdf" },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("copy-blob-to-r2 against the real apis' shapes", () => {
  it("copies each store to its bucket under the pathname, and never calls delete", async () => {
    const net = network();
    vi.stubGlobal("fetch", net.spy);
    const report = await run(
      {
        apply: true,
        concurrency: 2,
        stores: ["public", "private"],
        skip_prefixes: [],
        buckets: { public: "uploads", private: "docs" },
      },
      real_deps(env, () => {})
    );
    expect(report.stores.public?.copied).toBe(1);
    expect(report.stores.private?.copied).toBe(1);
    // the key is the pathname, percent-encoded on the wire
    expect([...net.r2.keys()].sort()).toEqual([
      "/docs/docs/u1/s.pdf",
      "/uploads/u/a%20b.png",
    ]);
    const put = net.calls.find(
      (c) => c.method === "PUT" && c.url.includes("/uploads/")
    );
    expect(put?.url).toBe(
      "https://acct.r2.cloudflarestorage.com/uploads/u/a%20b.png"
    );
    expect(put?.type).toBe("image/png");
    expect(put?.auth).toMatch(/^AWS4-HMAC-SHA256/);
    // the only methods ever sent: read, head, put
    expect(new Set(net.calls.map((c) => c.method))).toEqual(
      new Set(["GET", "HEAD", "PUT"])
    );
    expect(blob.del).not.toHaveBeenCalled();
    // the private store is read with its own token
    expect(blob.get).toHaveBeenCalledWith(expect.any(String), {
      access: "private",
      token: "priv-token",
    });
  });

  it("a key already in R2 with the same size is not written again", async () => {
    const net = network();
    net.r2.set("/uploads/u/a%20b.png", 10);
    vi.stubGlobal("fetch", net.spy);
    const report = await run(
      {
        apply: true,
        concurrency: 1,
        stores: ["public"],
        skip_prefixes: [],
        buckets: { public: "uploads", private: "docs" },
      },
      real_deps(env, () => {})
    );
    expect(report.stores.public?.skipped).toBe(1);
    expect(net.calls.some((c) => c.method === "PUT")).toBe(false);
  });

  describe("a public svg", () => {
    const SVG = "/uploads/u/logo.svg";
    const svg_blob = () =>
      blob.list.mockImplementation(async () => ({
        blobs: [
          {
            pathname: "u/logo.svg",
            url: "https://x.public.blob.vercel-storage.com/u/logo.svg",
            size: 10,
          },
        ],
        hasMore: false,
      }));
    const copy = (net: ReturnType<typeof network>) => {
      vi.stubGlobal("fetch", net.spy);
      return run(
        {
          apply: true,
          concurrency: 1,
          stores: ["public"],
          skip_prefixes: [],
          buckets: { public: "uploads", private: "docs" },
        },
        real_deps(env, () => {})
      );
    };

    it("is copied as a download, so its script cannot run on the uploads origin", async () => {
      svg_blob();
      const net = network();
      await copy(net);
      const put = net.calls.find((c) => c.method === "PUT");
      expect(put?.type).toBe("image/svg+xml");
      expect(put?.disposition).toBe("attachment");
    });

    it("a png is copied with no content-disposition", async () => {
      const net = network();
      await copy(net);
      const put = net.calls.find((c) => c.method === "PUT");
      expect(put?.disposition).toBeNull();
    });

    it("one already copied at the same size without attachment is written again", async () => {
      svg_blob();
      const net = network();
      net.r2.set(SVG, 10);
      net.served.set(SVG, { type: "image/svg+xml" });
      const report = await copy(net);
      expect(report.stores.public).toMatchObject({ replaced: 1, skipped: 0 });
      expect(net.served.get(SVG)?.disposition).toBe("attachment");
    });

    it("one already copied with attachment is left alone", async () => {
      svg_blob();
      const net = network();
      net.r2.set(SVG, 10);
      net.served.set(SVG, { type: "image/svg+xml", disposition: "attachment" });
      const report = await copy(net);
      expect(report.stores.public?.skipped).toBe(1);
      expect(net.calls.some((c) => c.method === "PUT")).toBe(false);
    });
  });

  it("a dry run only heads R2 and writes nothing", async () => {
    const net = network();
    vi.stubGlobal("fetch", net.spy);
    await run(
      {
        apply: false,
        concurrency: 1,
        stores: ["public", "private"],
        skip_prefixes: [],
        buckets: { public: "uploads", private: "docs" },
      },
      real_deps(env, () => {})
    );
    expect(new Set(net.calls.map((c) => c.method))).toEqual(new Set(["HEAD"]));
    expect(blob.get).not.toHaveBeenCalled();
  });
});

describe("--concurrency", () => {
  it("defaults to 4 and accepts 1 to 16", () => {
    expect(parse_concurrency(undefined)).toBe(4);
    expect(parse_concurrency("1")).toBe(1);
    expect(parse_concurrency("16")).toBe(16);
  });

  it.each(["abc", "0", "17", "2.5", ""])(
    "refuses %j instead of running with no workers",
    (raw) => {
      expect(() => parse_concurrency(raw)).toThrow("whole number from 1 to 16");
    }
  );
});

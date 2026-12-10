import { beforeEach, describe, expect, test, vi } from "vitest";

const vercel_get = vi.hoisted(() => vi.fn());
vi.mock("@vercel/blob", () => ({
  get: vercel_get,
  put: vi.fn(),
  del: vi.fn(),
}));

const { get_private, owns_ref, read_r2_private } = await import("./blob-store");
const { doc_source } = await import("./doc-access");

const REF = "r2://private/docs/u/a%20b.pdf";
const CFG = {
  endpoint: "https://acct.r2.cloudflarestorage.com/",
  access_key_id: "AKIDEXAMPLE",
  secret_access_key: "r2-secret-example",
  docs_bucket: "docs-bucket",
};

const ok = () =>
  new Response("pdf bytes", { headers: { "content-type": "application/pdf" } });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("r2 documents on the vercel build", () => {
  test("doc_source recognises an r2 private document and no other r2 reference", () => {
    expect(owns_ref(new URL(REF))).toBe(true);
    expect(doc_source(REF)).toEqual({
      source: "private",
      path: "docs/u/a b.pdf",
    });
    expect(doc_source("r2://private/u/not-a-doc.png")).toBeUndefined();
    expect(doc_source("r2://other/docs/u/a.pdf")).toBeUndefined();
  });

  test("a read is signed with r2's credentials and goes to the docs bucket", async () => {
    const http = vi.fn(async (_req: Request | string | URL) => ok());
    const doc = await read_r2_private(
      REF,
      CFG,
      http as unknown as typeof fetch
    );
    expect(doc?.blob.contentType).toBe("application/pdf");
    expect(await new Response(doc?.stream).text()).toBe("pdf bytes");

    const req = http.mock.calls[0]?.[0] as Request;
    expect(req.method).toBe("GET");
    expect(req.url).toBe(
      "https://acct.r2.cloudflarestorage.com/docs-bucket/docs/u/a%20b.pdf"
    );
    expect(req.redirect).toBe("error");
    const auth = req.headers.get("authorization") ?? "";
    expect(auth).toContain("AWS4-HMAC-SHA256");
    expect(auth).toContain("AKIDEXAMPLE/");
    expect(auth).not.toContain("r2-secret-example");
  });

  test.each([
    ["endpoint"],
    ["access_key_id"],
    ["secret_access_key"],
    ["docs_bucket"],
  ])("a missing %s reads as missing without any request", async (field) => {
    const http = vi.fn();
    const doc = await read_r2_private(
      REF,
      { ...CFG, [field]: undefined },
      http as unknown as typeof fetch
    );
    expect(doc).toBeNull();
    expect(http).not.toHaveBeenCalled();
  });

  test("a 404, an empty body or a failed request is null", async () => {
    const miss = vi.fn(async () => new Response("no", { status: 404 }));
    expect(
      await read_r2_private(REF, CFG, miss as unknown as typeof fetch)
    ).toBeNull();
    const boom = vi.fn(async () => {
      throw new TypeError("redirect");
    });
    expect(
      await read_r2_private(REF, CFG, boom as unknown as typeof fetch)
    ).toBeNull();
  });

  test("get_private never asks vercel blob about an r2 reference", async () => {
    // no r2 settings in the test env, so the read is null and goes nowhere
    expect(await get_private(REF)).toBeNull();
    expect(await get_private("r2://other/docs/u/a.pdf")).toBeNull();
    expect(vercel_get).not.toHaveBeenCalled();
  });

  test("a vercel blob reference is still read through the vercel client, with its own token only", async () => {
    vercel_get.mockResolvedValueOnce({
      statusCode: 200,
      stream: new Response("x").body,
      blob: { contentType: "application/pdf" },
    });
    const doc = await get_private(
      "https://abc.private.blob.vercel-storage.com/docs/u/a.pdf"
    );
    expect(doc?.statusCode).toBe(200);
    expect(vercel_get).toHaveBeenCalledOnce();
    expect(JSON.stringify(vercel_get.mock.calls[0])).not.toContain(
      "r2-secret-example"
    );
  });
});

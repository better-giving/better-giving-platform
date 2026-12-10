import { beforeEach, describe, expect, test, vi } from "vitest";

const vercel_get = vi.hoisted(() => vi.fn());
vi.mock("@vercel/blob", () => ({
  get: vercel_get,
  put: vi.fn(),
  del: vi.fn(),
}));
// the shell's own settings must not decide what these tests exercise
const r2_env = vi.hoisted(
  () =>
    ({}) as {
      endpoint?: string;
      access_key_id?: string;
      secret_access_key?: string;
      docs_bucket?: string;
    }
);
vi.mock("./env", async (actual) => ({
  ...(await actual<typeof import("./env")>()),
  blob_private: { read_write_token: "vercel-private-token" },
  r2_s3: r2_env,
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
  for (const k of Object.keys(r2_env)) delete r2_env[k as keyof typeof r2_env];
  vi.spyOn(console, "error").mockImplementation(() => {});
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
    expect(auth).toMatch(
      /Credential=AKIDEXAMPLE\/\d{8}\/auto\/s3\/aws4_request/
    );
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

  test("a 404 is a missing document and logs nothing", async () => {
    const miss = vi.fn(async () => new Response("no", { status: 404 }));
    expect(
      await read_r2_private(REF, CFG, miss as unknown as typeof fetch)
    ).toBeNull();
    expect(console.error).not.toHaveBeenCalled();
  });

  test.each([403, 500])(
    "a %i is null too, but is logged with the key and never the credentials",
    async (status) => {
      const bad = vi.fn(async () => new Response("denied", { status }));
      expect(
        await read_r2_private(REF, CFG, bad as unknown as typeof fetch)
      ).toBeNull();
      const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
      expect(logged).toContain(`(${status})`);
      expect(logged).toContain("docs/u/a b.pdf");
      expect(logged).not.toContain("r2-secret-example");
      expect(logged).not.toContain("AKIDEXAMPLE");
    }
  );

  test("a failed request is null and logged", async () => {
    const boom = vi.fn(async () => {
      throw new TypeError("redirect");
    });
    expect(
      await read_r2_private(REF, CFG, boom as unknown as typeof fetch)
    ).toBeNull();
    expect(console.error).toHaveBeenCalledOnce();
  });

  test("get_private reads an r2 reference from r2 and never asks vercel blob", async () => {
    Object.assign(r2_env, CFG);
    const http = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => ok());
    const doc = await get_private(REF);
    expect(doc?.statusCode).toBe(200);
    expect(http).toHaveBeenCalledOnce();
    expect(vercel_get).not.toHaveBeenCalled();
    http.mockRestore();
  });

  test("without r2 settings an r2 reference, in any scheme case, is null and goes nowhere", async () => {
    const http = vi.spyOn(globalThis, "fetch");
    expect(await get_private(REF)).toBeNull();
    expect(await get_private(REF.replace("r2:", "R2:"))).toBeNull();
    expect(await get_private("r2://other/docs/u/a.pdf")).toBeNull();
    expect(vercel_get).not.toHaveBeenCalled();
    expect(http).not.toHaveBeenCalled();
    http.mockRestore();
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
    expect(vercel_get).toHaveBeenCalledWith(
      "https://abc.private.blob.vercel-storage.com/docs/u/a.pdf",
      { access: "private", token: "vercel-private-token" }
    );
  });
});

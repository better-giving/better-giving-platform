import { beforeEach, describe, expect, test, vi } from "vitest";
import { doc_args } from "#/__tests__/fixtures/route-args";

const session = vi.hoisted(() => ({ id: "u-up" }));
vi.mock("#/.server/auth", () => ({
  get_session: async () => ({ user: { id: session.id } }),
}));
// the one db read `can_read_doc` makes: no record holds the document yet
vi.mock("$/pg/queries/doc-holders", () => ({
  doc_holders: async () => ({ reg_owners: [], npo_ids: [] }),
  is_npo_member: async () => false,
}));

// the two r2 buckets the worker binds, kept in memory: what the upload route
// stores lands in one of them under the key the store chose
const { puts, bucket } = vi.hoisted(() => {
  process.env.UPLOADS_PUBLIC_URL = "https://uploads.test";
  const puts: string[] = [];
  const bucket = (name: string) => ({
    put: async (key: string) => {
      puts.push(`${name} ${key}`);
      return {};
    },
  });
  return { puts, bucket };
});
vi.mock("cloudflare:workers", () => ({
  env: { UPLOADS_BUCKET: bucket("public"), DOCS_BUCKET: bucket("private") },
}));

import { action } from "#/routes/api.file-upload";
import { can_read_doc, doc_source, may_store_doc } from "$/doc-access";

beforeEach(() => {
  session.id = "u-up";
  puts.length = 0;
});

const upload = async (
  kind: "document" | "image",
  body: BlobPart,
  name: string
) => {
  const res = await action({
    ...doc_args(
      new Request(
        `https://bg.test/api/file-upload?kind=${kind}&filename=${name}`,
        {
          method: "POST",
          body: new Blob([body]),
        }
      )
    ),
  } as any);
  return (res as any).data.url as string;
};

describe("a document the upload route stored", () => {
  test("is read back as a private document of its uploader", async () => {
    const url = await upload("document", "%PDF-1.7\n", "statement.pdf");

    // the route really went to the private bucket
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatch(
      /^private docs\/u-up\/statement-[0-9a-f]{16}\.pdf$/
    );
    const src = doc_source(url);
    expect(src?.source).toBe("private");
    expect(src?.path).toMatch(/^docs\/u-up\/statement-[0-9a-f]{16}\.pdf$/);
  });

  test("opens for its uploader and no one else, before any record holds it", async () => {
    const url = await upload("document", "%PDF-1.7\n", "statement.pdf");
    const { path } = doc_source(url)!;

    expect(
      await can_read_doc({ id: "u-up", email: "up@example.com" }, url, path)
    ).toBe(true);
    expect(
      await can_read_doc({ id: "u-other", email: "o@example.com" }, url, path)
    ).toBe(false);
  });

  test("may be saved on a record by its uploader and no one else", async () => {
    const url = await upload("document", "%PDF-1.7\n", "statement.pdf");

    expect(may_store_doc("u-up", url, null)).toBe(true);
    expect(may_store_doc("u-other", url, null)).toBe(false);
  });
});

describe("an image the upload route stored", () => {
  test("is not a private document, so no one can save it as one", async () => {
    const url = await upload(
      "image",
      Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
      "logo.png"
    );

    expect(puts[0]).toMatch(/^public u\/logo-[0-9a-f]{16}\.png$/);
    expect(url).toMatch(/^https:\/\/uploads\.test\/u\/logo-[0-9a-f]{16}\.png$/);
    expect(doc_source(url)?.source).not.toBe("private");
    expect(may_store_doc("u-up", url, null)).toBe(false);
  });
});

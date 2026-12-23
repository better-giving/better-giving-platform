import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { OLD_PRIVATE, OLD_PUBLIC } from "#/__tests__/fixtures/doc-origins";
import { loader } from "#/routes/api.docs";
import { doc_href } from "@/docs";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { store_doc } from "$/blob-upload";
import { may_store_doc } from "$/doc-access";
import { doc_url_aliases } from "$/pg/schema/doc-alias";
import { registrations } from "$/pg/schema/registration";
import { create_test_db, type TestDb } from "$/pg/test-utils/pglite";
import type { IR2Bucket } from "$/r2-store";

const state = vi.hoisted(() => ({
  db: null as TestDb | null,
  email: "owner@example.com",
  objects: new Map<string, Blob>(),
}));

vi.mock("#/.server/auth", () => ({
  get_session: async () => ({ user: { id: "viewer", email: state.email } }),
}));
vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        return Reflect.get(state.db!.db, prop);
      },
    }
  ),
}));
vi.mock("cloudflare:workers", () => {
  const bucket: IR2Bucket = {
    async get(key) {
      const file = state.objects.get(key);
      return file
        ? { body: file.stream(), httpMetadata: { contentType: file.type } }
        : null;
    },
    async put(key, file) {
      state.objects.set(key, file);
      return {};
    },
    delete: vi.fn(),
  };
  return { env: { DOCS_BUCKET: bucket } };
});

const old = OLD_PUBLIC + "/u/application-abc.pdf";
const copied = OLD_PRIVATE + "/docs/migrated/reg%20one-abc.pdf";
const pdf = (body: string) => new Blob([body], { type: "application/pdf" });
let fresh: string;
const open = (ref: string) =>
  loader({
    ...doc_args(new Request("https://bg.test" + doc_href(ref))),
    params: {},
    context: {},
  } as any) as Promise<Response>;

beforeAll(async () => {
  state.db = await create_test_db();
  state.objects.set("docs/migrated/reg one-abc.pdf", pdf("%PDF-copied"));
  fresh = (
    await store_doc("u1", "bank 100%.pdf", pdf("%PDF-new"), "application/pdf")
  ).url;
  await state.db.db.insert(registrations).values({
    id: "reg-doc",
    r_id: state.email,
    r_proof_of_identity: copied,
    o_bank_statement: fresh,
  });
  await state.db.db
    .insert(doc_url_aliases)
    .values({ old_url: old, new_url: copied });
}, 30000);
afterEach(() => {
  state.email = "owner@example.com";
  vi.unstubAllGlobals();
});
afterAll(async () => {
  await state.db?.client.close();
});

test("the old link, copied document and new upload serve the right private bytes without an external request", async () => {
  vi.stubGlobal("fetch", vi.fn());
  for (const [ref, bytes] of [
    [old, "%PDF-copied"],
    [copied, "%PDF-copied"],
    [fresh, "%PDF-new"],
  ] as const) {
    const result = await open(ref);
    expect(result.status).toBe(200);
    expect(result.headers.get("content-type")).toBe("application/pdf");
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(await result.text()).toBe(bytes);
  }
  expect(fetch).not.toHaveBeenCalled();
});

test("only the current holder can open these documents", async () => {
  state.email = "other@example.com";
  for (const ref of [old, copied, fresh])
    expect((await open(ref)).status).toBe(404);
});

test("existing values can stay, but only new private uploads can be added", () => {
  expect(may_store_doc("u1", copied, copied)).toBe(true);
  expect(may_store_doc("u1", OLD_PRIVATE + "/docs/u1/old.pdf", null)).toBe(
    false
  );
  expect(may_store_doc("u1", fresh, null)).toBe(true);
});

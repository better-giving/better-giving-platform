import { beforeEach, describe, expect, test, vi } from "vitest";
import { OLD_PRIVATE, OLD_PUBLIC } from "#/__tests__/fixtures/doc-origins";
import { doc_args } from "$/__tests__/fixtures/route-args";

const session = vi.hoisted(() => ({
  user: null as { id: string; email: string; role?: string } | null,
}));
const read_doc = vi.hoisted(() => vi.fn());
const holders = vi.hoisted(() => ({
  doc_holders: vi.fn(),
  is_npo_member: vi.fn(),
  moved_copy: vi.fn(),
}));

vi.mock("#/.server/auth", async () => {
  const { redirect } = await import("react-router");
  return {
    get_session: async () => ({ user: session.user ?? undefined }),
    to_auth: () => redirect("/signup"),
  };
});
vi.mock("$/blob-upload", () => ({ DOC_PREFIX: "docs/", read_doc }));
vi.mock("$/pg/queries/doc-holders", () => holders);

import { doc_href } from "@/docs";
import { loader } from "./api.docs";

const OWNER = { id: "u-owner", email: "owner@example.com" };
const STAFF = { id: "u-staff", email: "staff@example.com", role: "admin" };
const OTHER = { id: "u-other", email: "other@example.com" };
const MEMBER = { id: "u-member", email: "member@example.com" };

const PRIVATE = "r2://private/docs/u-x/id-abc.pdf";
const LEGACY = OLD_PUBLIC + "/u/statement-abc.pdf";

/** the records that name a document: a registration owned by OWNER, and a
 * banking application of nonprofit 7 */
const hold = (ref: string, by: "reg" | "bank" | "none") =>
  holders.doc_holders.mockImplementation(async (r: string) => ({
    reg_owners: by === "reg" && r === ref ? [OWNER.email] : [],
    npo_ids: by === "bank" && r === ref ? [7] : [],
  }));

const open = (ref: string | null) =>
  loader({
    ...doc_args(
      new Request(
        `https://bg.test${ref === null ? "/api/docs" : doc_href(ref)}`
      )
    ),
    params: {},
    context: {},
  } as any) as Promise<Response>;

const stream = (text = "%PDF-1.7") =>
  new Response(text).body as ReadableStream<Uint8Array>;
const found = (contentType = "application/pdf") => ({
  statusCode: 200,
  stream: stream(),
  blob: { contentType },
});

beforeEach(() => {
  session.user = null;
  read_doc.mockReset().mockImplementation(async () => found());
  holders.moved_copy.mockReset().mockResolvedValue(undefined);
  holders.doc_holders.mockReset().mockResolvedValue({
    reg_owners: [],
    npo_ids: [],
  });
  holders.is_npo_member
    .mockReset()
    .mockImplementation(
      async (id: string, npo_ids: number[]) =>
        id === MEMBER.id && npo_ids.includes(7)
    );
  vi.stubGlobal("fetch", vi.fn());
});

describe("signed out", () => {
  test("is sent to sign in, and nothing is read", async () => {
    hold(PRIVATE, "reg");
    const err = await open(PRIVATE).catch((e) => e);
    expect(err).toBeInstanceOf(Response);
    expect(err.status).toBe(302);
    expect(read_doc).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("a private document", () => {
  test("opens for the registrant who owns the registration", async () => {
    session.user = OWNER;
    hold(PRIVATE, "reg");
    const res = await open(PRIVATE);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("%PDF-1.7");
    expect(read_doc).toHaveBeenCalledWith(PRIVATE);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("opens for staff when a record holds it", async () => {
    session.user = STAFF;
    hold(PRIVATE, "reg");
    expect((await open(PRIVATE)).status).toBe(200);
  });

  test("is a 404 for staff when no record holds it", async () => {
    session.user = STAFF;
    hold(PRIVATE, "none");
    expect((await open(PRIVATE)).status).toBe(404);
    expect(read_doc).not.toHaveBeenCalled();
  });

  test("opens a bank statement for the nonprofit's own admins", async () => {
    session.user = MEMBER;
    hold(PRIVATE, "bank");
    expect((await open(PRIVATE)).status).toBe(200);
  });

  test("is a 404, not a 403, for a user of another nonprofit", async () => {
    session.user = OTHER;
    hold(PRIVATE, "bank");
    const res = await open(PRIVATE);
    expect(res.status).toBe(404);
    expect(read_doc).not.toHaveBeenCalled();
  });

  test("is a 404 for another user's registration", async () => {
    session.user = OTHER;
    hold(PRIVATE, "reg");
    expect((await open(PRIVATE)).status).toBe(404);
    expect(read_doc).not.toHaveBeenCalled();
  });

  test("opens for its uploader before any record holds it", async () => {
    session.user = { id: "u-x", email: "x@example.com" };
    hold(PRIVATE, "none");
    expect((await open(PRIVATE)).status).toBe(200);
  });

  test("an old private link in the uploader's folder still needs a record", async () => {
    session.user = { id: "u-x", email: "x@example.com" };
    const copied = OLD_PRIVATE + "/docs/u-x/id-abc.pdf";
    hold(copied, "none");
    expect((await open(copied)).status).toBe(404);
    expect(read_doc).not.toHaveBeenCalled();
  });

  test("is a 404 for its uploader once a record they have no part in holds it", async () => {
    session.user = { id: "u-x", email: "x@example.com" };
    hold(PRIVATE, "bank");
    expect((await open(PRIVATE)).status).toBe(404);
  });

  test("opens for staff their own upload before any record holds it", async () => {
    session.user = STAFF;
    hold(PRIVATE, "none");
    const own = `r2://private/docs/${STAFF.id}/statement-abc.pdf`;
    expect((await open(own)).status).toBe(200);
  });

  test("is a 404 for someone else's unsaved upload", async () => {
    session.user = OTHER;
    hold(PRIVATE, "none");
    expect((await open(PRIVATE)).status).toBe(404);
  });

  // a bare `%2e%2e` segment never reaches `doc_source`: the url parser folds it
  // away, leaving the victim's own path for the folder check to refuse. an
  // encoded slash keeps the dots inside one segment, so the parser leaves it
  // and it only decodes to `docs/<own id>/../<victim id>/…` in `doc_source`.
  test.each([
    ["dots and an encoded slash", "%2e%2e%2fu-x"],
    ["plain dots and an encoded slash", "..%2fu-x"],
    ["an encoded dot segment", "%2e%2e/u-x"],
  ])("cannot reach another uploader's folder through %s", async (_, hop) => {
    session.user = OTHER;
    hold(PRIVATE, "none");
    const sneaky = `r2://private/docs/${OTHER.id}/${hop}/id-abc.pdf`;
    expect((await open(sneaky)).status).toBe(404);
    expect(read_doc).not.toHaveBeenCalled();
  });

  test("is a 404 when the file is gone from the store", async () => {
    session.user = OWNER;
    hold(PRIVATE, "reg");
    read_doc.mockResolvedValue(null);
    expect((await open(PRIVATE)).status).toBe(404);
  });

  test("is a 404 when the store refuses the reference", async () => {
    session.user = OWNER;
    hold(PRIVATE, "reg");
    read_doc.mockRejectedValue(new Error("object missing"));
    expect((await open(PRIVATE)).status).toBe(404);
  });

  test.each([
    ["html", "text/html"],
    ["svg, which carries script", "image/svg+xml"],
    ["svg with a charset", "Image/SVG+XML; charset=utf-8"],
    ["no type at all", ""],
  ])("downloads, never displays: %s", async (_, type) => {
    session.user = OWNER;
    hold(PRIVATE, "reg");
    read_doc.mockResolvedValue(found(type));
    const res = await open(PRIVATE);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toBe("attachment");
  });

  test.each([
    ["application/pdf", "application/pdf"],
    ["image/png", "image/png"],
    ["image/jpeg", "image/jpeg"],
    ["image/webp", "image/webp"],
    ["a pdf with parameters", "Application/PDF; charset=binary"],
  ])("displays inline: %s", async (type, sent) => {
    session.user = OWNER;
    hold(PRIVATE, "reg");
    read_doc.mockResolvedValue(found(sent));
    const res = await open(PRIVATE);
    expect(res.headers.get("content-type")).toBe(
      type.startsWith("a pdf") ? "application/pdf" : type
    );
    expect(res.headers.get("content-disposition")).toBe("inline");
  });
});

describe("a reference that names nothing", () => {
  test.each([
    ["no ref", null],
    ["not a url", "N/A"],
    ["a url off our stores", "https://evil.example/docs/u-owner/x.pdf"],
    ["a file url", "file:///etc/passwd"],
    [
      "a held url with a fragment added",
      "r2://private/docs/u-owner/id-abc.pdf#a",
    ],
    [
      "a held url with a query added",
      "r2://private/docs/u-owner/id-abc.pdf?a=1",
    ],
    ["a malformed escape", OLD_PUBLIC + "/u/%E0.pdf"],
    ["another private store", "https://other.example/docs/u-owner/x.pdf"],
    ["another public store", "https://other.example/u/x.pdf"],
    ["a similar host", OLD_PRIVATE + ".example/docs/u-owner/x.pdf"],
    ["a public store over http", LEGACY.replace("https:", "http:")],
    [
      "a private store over http",
      OLD_PRIVATE.replace("https:", "http:") + "/docs/u-owner/x.pdf",
    ],
    ["a private-store path outside docs/", "r2://private/u/u-owner/x.pdf"],
    [
      "a private-store path that only starts like docs/",
      "r2://private/docs-x/u-owner/x.pdf",
    ],
  ])("is a 404: %s", async (_, ref) => {
    session.user = OWNER;
    // held by the caller's own record, so only the reference itself refuses
    if (ref) hold(ref, "reg");
    expect((await open(ref)).status).toBe(404);
    expect(read_doc).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("an old link", () => {
  beforeEach(() => {
    holders.moved_copy.mockResolvedValue(PRIVATE);
  });

  test("reads its private copy from the bucket", async () => {
    session.user = OWNER;
    hold(LEGACY, "reg");
    const res = await open(LEGACY);
    expect(res.status).toBe(200);
    expect(holders.moved_copy).toHaveBeenCalledWith(LEGACY);
    expect(read_doc).toHaveBeenCalledWith(PRIVATE);
    expect(fetch).not.toHaveBeenCalled();
  });

  test("opens for staff and for the nonprofit's admins", async () => {
    hold(LEGACY, "bank");
    session.user = MEMBER;
    expect((await open(LEGACY)).status).toBe(200);
    hold(LEGACY, "reg");
    session.user = STAFF;
    expect((await open(LEGACY)).status).toBe(200);
  });

  test("is a 404 for anyone else, with nothing fetched", async () => {
    session.user = OTHER;
    hold(LEGACY, "reg");
    expect((await open(LEGACY)).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  test("is a 404 when no record holds it, even for the staff", async () => {
    session.user = STAFF;
    hold(LEGACY, "none");
    expect((await open(LEGACY)).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  test.each([undefined, LEGACY, "https://other.example/docs/x.pdf"])(
    "a missing or invalid alias returns 404 without a network call (%s)",
    async (target) => {
      session.user = OWNER;
      hold(LEGACY, "reg");
      holders.moved_copy.mockResolvedValue(target);
      expect((await open(LEGACY)).status).toBe(404);
      expect(read_doc).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  test("a missing private copy never falls back to the old link", async () => {
    session.user = OWNER;
    hold(LEGACY, "reg");
    read_doc.mockResolvedValue(null);
    expect((await open(LEGACY)).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });
});

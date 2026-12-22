import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// --- mocks (hoisted) ---

const session = vi.hoisted(() => ({
  user: null as { id: string; email: string; role?: string } | null,
}));

const w_form_owner = vi.hoisted(() => ({
  row: null as { email: string } | null,
}));

const download = vi.hoisted(() => vi.fn());

const user_by_w_form = vi.hoisted(() => vi.fn());

const is_fsa_doc_eid = vi.hoisted(() => vi.fn());

const reg_owner_by_w9_doc_eid = vi.hoisted(() => vi.fn());

vi.mock("#/.server/auth", () => ({
  get_session: vi.fn(async () => ({ user: session.user ?? undefined })),
}));

vi.mock("$/pg/queries/user", () => ({ user_by_w_form }));

vi.mock("$/pg/queries/registration", () => ({
  is_fsa_doc_eid,
  reg_owner_by_w9_doc_eid,
}));

vi.mock("$/kit/anvil", () => ({ download_documents: download }));

// --- imports (after mocks hoisted) ---

import { loader } from "./route";

const OWNER = { id: "user-1", email: "one@example.com" };
const OTHER = { id: "user-2", email: "two@example.com" };

const EID = "eid-w9";
const FSA = "eid-fsa";
/** a path b registration's w-9, held on the registration, not the user */
const REG_W9 = "eid-reg-w9";

beforeEach(() => {
  session.user = null;
  w_form_owner.row = null;
  download.mockReset();
  download.mockImplementation(async () => new Response("zip-bytes"));
  user_by_w_form.mockReset();
  user_by_w_form.mockImplementation(async () => w_form_owner.row ?? undefined);
  is_fsa_doc_eid.mockReset();
  is_fsa_doc_eid.mockImplementation(async (eid: string) => eid === FSA);
  reg_owner_by_w9_doc_eid.mockReset();
  reg_owner_by_w9_doc_eid.mockImplementation(async (eid: string) =>
    eid === REG_W9 ? OWNER.email : undefined
  );
});

afterEach(() => {
  vi.clearAllMocks();
});

const call = (eid?: string) =>
  (loader as any)({
    request: new Request(`https://app.test/api/anvil-doc/${eid}`),
    params: { eid },
    context: {},
  }) as Promise<Response>;

describe("anvil doc download", () => {
  it("refuses a w-9 eid with no session", async () => {
    w_form_owner.row = { email: OWNER.email };

    const res = await call(EID);

    expect(res.status).toBe(403);
    // the zip carries a taxpayer id — it must not leave the server at all
    expect(download).not.toHaveBeenCalled();
  });

  it("refuses a w-9 eid requested by a different signed-in user", async () => {
    w_form_owner.row = { email: OWNER.email };
    session.user = { ...OTHER };

    const res = await call(EID);

    expect(res.status).toBe(403);
    expect(download).not.toHaveBeenCalled();
  });

  it("serves a w-9 to the user whose row holds the eid", async () => {
    w_form_owner.row = { email: OWNER.email };
    session.user = { ...OWNER };

    const res = await call(EID);

    expect(res.status).toBe(200);
    expect(user_by_w_form).toHaveBeenCalledWith(EID);
    expect(download).toHaveBeenCalledWith(EID);
    expect(await res.text()).toBe("zip-bytes");
    // the zip carries a taxpayer id: no shared cache, no disk cache, and the
    // answer varies by who is asking
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("vary")).toBe("cookie");
  });

  it("serves a recorded agreement with no session", async () => {
    // the fund services agreement: its link is emailed to a registrant who
    // has no session and may be on another device
    const res = await call(FSA);

    expect(res.status).toBe(200);
    expect(is_fsa_doc_eid).toHaveBeenCalledWith(FSA);
    // recognising the agreement ends the question — the w-9 lookup is the
    // fallback, not a second opinion
    expect(user_by_w_form).not.toHaveBeenCalled();
    expect(download).toHaveBeenCalledWith(FSA);
    // one set of headers for both document kinds — no branch to get wrong
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("vary")).toBe("cookie");
  });

  it("refuses an eid no record claims", async () => {
    // an orphaned w-9 — the signer has since signed another, so `w_form` has
    // moved on and nothing names this document. served on a miss it would be
    // a taxpayer id handed to whoever held the eid.
    const res = await call("eid-orphan");

    expect(res.status).toBe(403);
    expect(download).not.toHaveBeenCalled();
  });

  it("refuses an eid no record claims even for a signed-in user", async () => {
    session.user = { ...OTHER };

    const res = await call("eid-orphan");

    expect(res.status).toBe(403);
    expect(download).not.toHaveBeenCalled();
  });

  it("shows a message, not a file, when the download fails", async () => {
    download.mockResolvedValue(
      new Response("no such document", { status: 404 })
    );

    const res = await call(FSA);

    expect(res.status).toBe(404);
    // the browser would save an attachment, and the applicant would open an
    // error as if it were their document
    expect(res.headers.get("content-disposition")).toBeNull();
    expect(await res.text()).toContain("Try again");
  });

  it("never reaches anvil without an eid", async () => {
    const res = await call(undefined);

    expect(res.status).toBe(404);
    expect(download).not.toHaveBeenCalled();
  });
});

describe("a registration's w-9", () => {
  it("is served to the registration's applicant", async () => {
    session.user = { ...OWNER };

    const res = await call(REG_W9);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain(
      "bettergiving-w9.zip"
    );
    expect(download).toHaveBeenCalledOnce();
  });

  it("is served to staff", async () => {
    session.user = { id: "admin-1", email: "ops@example.com", role: "admin" };

    const res = await call(REG_W9);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain(
      "bettergiving-w9.zip"
    );
    expect(download).toHaveBeenCalledOnce();
  });

  it.each([
    ["no session", null],
    ["another user", { ...OTHER }],
  ])("is refused to %s", async (_, user) => {
    session.user = user;

    const res = await call(REG_W9);

    expect(res.status).toBe(403);
    expect(download).not.toHaveBeenCalled();
  });
});

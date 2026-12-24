import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { doc_args } from "$/__tests__/fixtures/route-args";

// --- mocks (hoisted) ---

const session = vi.hoisted(() => ({
  user: { email: "one@example.com" } as { email: string; role?: string } | null,
}));
const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const request_graphql = vi.hoisted(() => vi.fn());
const weld_fn = vi.hoisted(() => vi.fn());
const weld_data_create = vi.hoisted(() => vi.fn());
const user_update = vi.hoisted(() => vi.fn());

vi.mock("#/.server/auth", () => ({ to_auth: vi.fn(() => "to-auth") }));
vi.mock("#/pages/registration/data/reg-user", () => ({
  reg_user: vi.fn(async () =>
    session.user ? { user: session.user, grant: false } : null
  ),
}));
vi.mock("$/pg/db", () => ({
  get db() {
    return test_db.current!.db;
  },
}));
vi.mock("$/pg/queries/user", () => ({ user_update }));
vi.mock("$/kit/anvil", () => ({ anvil: { requestGraphQL: request_graphql } }));
vi.mock(import("#/.server/registration/weld-data"), async (importOriginal) => ({
  ...(await importOriginal()),
  weld_data_create,
  weld_fn,
}));

// --- imports (after mocks hoisted) ---

import { action } from "#/routes/_app.register.$reg_id.w9-start/route";
import { reg_get, reg_owner_by_w9_doc_eid } from "$/pg/queries/registration";
import { registrations } from "$/pg/schema/registration";
import { create_test_db, type TestDb } from "$/pg/test-utils/pglite";
import { loader } from "./api";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OWNER = "one@example.com";
const MINE = "weld-data-mine";
const DOC = "doc-group-1";
const RELEASED = "2026-12-24T09:00:00.000Z";
const weld_response = (data: unknown) => ({ data: { data: { data } } });
const complete = weld_response({
  isAllComplete: true,
  documentGroup: { eid: DOC },
});
const CONTINUE = "https://app.useanvil.com/form/bg/reg-w9/weld-data-mine";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  session.user = { email: OWNER };
  const { db } = test_db.current!;
  await db.delete(registrations);
  await db.insert(registrations).values({
    id: RID,
    r_id: OWNER,
    status: "01",
    o_type: "us-model-c",
    fsa_released_at: RELEASED,
  });
  request_graphql.mockResolvedValue(complete);
  weld_fn.mockResolvedValue({ eid: "weld-1" });
  weld_data_create.mockResolvedValue({ eid: MINE, continueURL: CONTINUE });
});

const settle = async (p: Promise<unknown>): Promise<Response> => {
  try {
    return (await p) as Response;
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
};

const start = () =>
  settle(
    (action as any)({
      ...doc_args(
        new Request(`https://app.test/register/${RID}/w9-start`, {
          method: "POST",
        })
      ),
      params: { reg_id: RID },
      context: {},
    })
  );

const signed = (eid: string, wd = eid) => {
  const q = `?weldDataEid=${eid}&wd=${wd}&weldDataStatus=completed`;
  return settle(
    (loader as any)({
      ...doc_args(new Request(`https://app.test/register/w9-signed${q}`)),
      params: {},
      context: {},
    })
  );
};

describe("w-9 start", () => {
  it("keeps the W-9 closed until staff release, even on a direct post", async () => {
    await test_db
      .current!.db.update(registrations)
      .set({ fsa_released_at: null });

    expect((await start()).status).toBe(409);
    expect(weld_fn).not.toHaveBeenCalled();
    expect(weld_data_create).not.toHaveBeenCalled();
  });

  it("stores the minted eid on the registration, then sends the signer to anvil", async () => {
    const res = await start();

    expect(weld_fn).toHaveBeenCalledWith("reg-w9");
    expect((await reg_get(RID))?.o_w9_weld_eid).toBe(MINE);
    expect(res.headers.get("location")).toBe(CONTINUE);
  });

  it.each([
    ["the applicant switches paths", { o_type: "501c3" }],
    ["staff withdraw release", { fsa_released_at: null }],
    ["another tab opens a W-9", { o_w9_weld_eid: "new-weld" }],
  ] as const)("discards a form minted while %s", async (_, change) => {
    weld_data_create.mockImplementationOnce(async () => {
      await test_db.current!.db.update(registrations).set(change);
      return { eid: MINE, continueURL: CONTINUE };
    });
    expect((await start()).status).toBe(409);
    expect(await reg_get(RID)).toMatchObject({
      o_w9_weld_eid: null,
      ...change,
    });
  });

  it("refuses anyone but the applicant, staff included", async () => {
    session.user = { email: "ops@example.com", role: "admin" };

    const res = await start();

    expect(res.status).toBe(403);
    expect(weld_data_create).not.toHaveBeenCalled();
  });

  it("says the w-9 could not open when anvil fails", async () => {
    weld_data_create.mockRejectedValueOnce(new Error("anvil"));

    const res = await start();

    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({
      message: "We couldn't open the W-9. Please try again later.",
    });
    expect((await reg_get(RID))?.o_w9_weld_eid).toBeNull();
  });
});

describe("w-9 callback", () => {
  beforeEach(async () => {
    await test_db
      .current!.db.update(registrations)
      .set({ o_w9_weld_eid: MINE });
  });

  it("a replacement W-9 needs another review, a repeated callback keeps the release", async () => {
    const released = {
      fsa_review_requested_at: RELEASED,
      fsa_released_at: RELEASED,
      fsa_alerted_at: RELEASED,
      o_fsa_signing_url: "https://example.org/sign",
    };
    const db = test_db.current!.db;
    await db.update(registrations).set({ ...released, o_w9_doc_eid: "old" });
    expect((await signed(MINE)).status).toBe(302);
    expect((await signed(MINE)).status).toBe(302);
    expect(await reg_get(RID)).toMatchObject({
      o_w9_doc_eid: DOC,
      fsa_review_requested_at: null,
      fsa_released_at: null,
      fsa_alerted_at: RELEASED,
      o_fsa_signing_url: null,
    });
    await db.update(registrations).set(released);
    expect((await signed(MINE)).status).toBe(302);
    expect(await reg_get(RID)).toMatchObject(released);
  });

  it("keeps staff release on the first signed W-9 and returns to the project", async () => {
    const res = await signed(MINE);

    expect(await reg_get(RID)).toMatchObject({
      o_w9_doc_eid: DOC,
      fsa_released_at: RELEASED,
    });
    expect(res.headers.get("location")).toBe(`/register/${RID}/details`);
    // the applicant's own tax form stays as it was
    expect(user_update).not.toHaveBeenCalled();
  });

  it("refuses a pending W-9 after staff withdraw release", async () => {
    await test_db
      .current!.db.update(registrations)
      .set({ fsa_released_at: null });
    expect((await signed(MINE)).status).toBe(409);
    expect(request_graphql).not.toHaveBeenCalled();
    expect((await reg_get(RID))?.o_w9_doc_eid).toBeNull();
  });

  it.each([
    ["switches paths", { o_type: "501c3" }],
    ["loses release", { fsa_released_at: null }],
    [
      "gets a different release",
      { fsa_released_at: "2026-12-25T09:00:00.000Z" },
    ],
    [
      "starts another W-9",
      { o_w9_weld_eid: "new-weld", o_w9_doc_eid: "new-doc" },
    ],
  ] as const)(
    "discards a delayed callback if the applicant %s",
    async (_, change) => {
      request_graphql.mockImplementationOnce(async () => {
        await test_db.current!.db.update(registrations).set(change);
        return complete;
      });
      expect((await signed(MINE)).status).toBe(409);
      expect(await reg_get(RID)).toMatchObject({
        o_w9_doc_eid: null,
        ...change,
      });
    }
  );

  it("refuses an eid stored on no registration, before asking anvil", async () => {
    const res = await signed("weld-data-theirs", MINE);

    expect(res.status).toBe(403);
    expect(request_graphql).not.toHaveBeenCalled();
  });

  it("refuses another user's eid", async () => {
    session.user = { email: "two@example.com" };

    const res = await signed(MINE);

    expect(res.status).toBe(403);
    expect(request_graphql).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a generated document awaiting signatures",
      { isAllComplete: false, documentGroup: { eid: DOC } },
    ],
    [
      "a non-boolean completion flag",
      { isAllComplete: "false", documentGroup: { eid: DOC } },
    ],
    [
      "a completed form missing its documents",
      { isAllComplete: true, documentGroup: null },
    ],
  ] as const)("stores nothing for %s", async (_, data) => {
    request_graphql.mockResolvedValueOnce(weld_response(data));

    const res = await signed(MINE, "weld-data-theirs");

    expect(request_graphql).toHaveBeenCalledWith(
      expect.objectContaining({ variables: { eid: MINE } })
    );
    expect(res.status).toBe(409);
    expect((await reg_get(RID))?.o_w9_doc_eid).toBeNull();
  });

  it("answers 500 and stores nothing when the signed W-9 cannot be read back", async () => {
    request_graphql.mockRejectedValueOnce(new Error("anvil"));

    const res = await signed(MINE);

    expect(res.status).toBe(500);
    expect((await reg_get(RID))?.o_w9_doc_eid).toBeNull();
  });
});

describe("signed w-9 owner", () => {
  it("is the applicant whose application holds that w-9", async () => {
    const { db } = test_db.current!;
    await db
      .update(registrations)
      .set({ o_w9_weld_eid: MINE, o_w9_doc_eid: DOC });
    await db.insert(registrations).values({
      id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
      r_id: "two@example.com",
      o_w9_weld_eid: "weld-data-theirs",
      o_w9_doc_eid: "doc-group-2",
    });

    expect(await reg_owner_by_w9_doc_eid(DOC)).toBe(OWNER);
    expect(await reg_owner_by_w9_doc_eid("doc-group-2")).toBe(
      "two@example.com"
    );
    expect(await reg_owner_by_w9_doc_eid("doc-group-unknown")).toBeUndefined();
  });
});

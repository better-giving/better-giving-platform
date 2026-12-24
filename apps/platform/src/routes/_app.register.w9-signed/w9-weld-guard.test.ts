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
const user_update = vi.hoisted(() => vi.fn());
const enqueue = vi.hoisted(() => vi.fn());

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
vi.mock("$/kit/queue", () => ({ enqueue }));
vi.mock("$/kit/anvil", () => ({ anvil: { requestGraphQL: request_graphql } }));

// --- imports (after mocks hoisted) ---

import { reg_get, reg_owner_by_w9_doc_eid } from "$/pg/queries/registration";
import { registrations } from "$/pg/schema/registration";
import { create_test_db, type TestDb } from "$/pg/test-utils/pglite";
import { loader } from "./api";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OWNER = "one@example.com";
const MINE = "weld-data-mine";
const DOC = "doc-group-1";
const SENT = "2026-12-24T09:00:00.000Z";
const weld_response = (data: unknown) => ({ data: { data: { data } } });
const complete = weld_response({
  isAllComplete: true,
  documentGroup: { eid: DOC },
});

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
    status: "02",
    o_type: "us-model-c",
    w9_sent_at: SENT,
  });
  request_graphql.mockResolvedValue(complete);
});

const settle = async (p: Promise<unknown>): Promise<Response> => {
  try {
    return (await p) as Response;
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
};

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

describe("w-9 callback", () => {
  beforeEach(async () => {
    await test_db
      .current!.db.update(registrations)
      .set({ o_w9_weld_eid: MINE });
  });

  it("saves the signed W-9 and returns to the signing page, once", async () => {
    const res = await signed(MINE);

    const saved = await reg_get(RID);
    expect(saved).toMatchObject({ o_w9_doc_eid: DOC, w9_sent_at: SENT });
    expect(res.headers.get("location")).toBe(`/register/${RID}/sign`);
    // the applicant's own tax form stays as it was
    expect(user_update).not.toHaveBeenCalled();

    // anvil's redirect can arrive twice
    expect((await signed(MINE)).status).toBe(302);
    expect(await reg_get(RID)).toEqual(saved);
    // staff hear of it once, when it is the last signature
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: "reg-updated",
        payload: expect.objectContaining({ id: RID, o_w9_doc_eid: DOC }),
      })
    );
  });

  it("saves the W-9 after an agreement signed first", async () => {
    await test_db
      .current!.db.update(registrations)
      .set({ fsa_released_at: SENT, o_fsa_signed_doc_url: "https://s/signed" });

    expect((await signed(MINE)).status).toBe(302);
    expect((await reg_get(RID))?.o_w9_doc_eid).toBe(DOC);
  });

  it.each([
    ["the application is rejected", { status: "04", w9_sent_at: null }],
    ["the W-9 is no longer sent", { w9_sent_at: null }],
    [
      "the applicant starts another W-9",
      { o_w9_weld_eid: "new-weld", o_w9_doc_eid: "new-doc" },
    ],
  ] as const)(
    "discards a delayed callback if meanwhile %s",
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
      expect(enqueue).not.toHaveBeenCalled();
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

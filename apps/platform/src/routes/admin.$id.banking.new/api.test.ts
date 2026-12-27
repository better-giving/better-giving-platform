import { beforeEach, describe, expect, it, vi } from "vitest";

// --- mocks (hoisted) ---

const q = vi.hoisted(() => ({
  bapp_get: vi.fn(),
  bapp_put: vi.fn(),
  npo_bapp_count: vi.fn(),
  lock: vi.fn(),
  open_count: vi.fn(),
  enqueue: vi.fn(),
}));

/** the transaction handle the filing runs in */
const TX = vi.hoisted(() => ({ tx: true }));

vi.mock("$/pg/db", () => ({
  db: { transaction: (fn: (tx: unknown) => unknown) => fn(TX) },
}));
vi.mock("$/pg/queries/bank-change-requests", () => ({
  lock_npo_bank_accounts: q.lock,
  npo_open_bank_request_count: q.open_count,
}));
vi.mock("$/pg/queries/banking", () => ({
  bapp_get: q.bapp_get,
  bapp_put: q.bapp_put,
  npo_bapp_count: q.npo_bapp_count,
}));
vi.mock("$/kit/queue", () => ({ enqueue: q.enqueue }));
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({ user_ctx: true })
);
vi.mock("#/.server/toast", async () => {
  const { redirect } = await import("react-router");
  return { redirectWithSuccess: vi.fn((url: string) => redirect(url)) };
});

// --- imports (after mocks hoisted) ---

import { admin_ctx, user_ctx } from "#/.server/auth";
import { action, loader } from "./api";

const OWN_NPO = 11;
const OTHER_NPO = 22;
const MEMBER = { id: "u-1", email: "member@test.com" };
/** the private R2 reference prefix */
const STORE = "r2://private";
const OWN_STATEMENT = `${STORE}/docs/u-1/statement-abc.pdf`;

const call = (body: object) =>
  (action as any)({
    request: new Request(`https://app.test/admin/${OWN_NPO}/banking/new`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: { id: String(OWN_NPO) },
    context: {
      get: (k: unknown) =>
        k === admin_ctx ? OWN_NPO : k === user_ctx ? MEMBER : undefined,
    },
  });

const body = (endowmentID: number, publicUrl = OWN_STATEMENT) => ({
  wiseRecipientID: "40000001",
  endowmentID,
  bankSummary: "USD account ending in 1234",
  bankStatementFile: { name: "s.pdf", publicUrl },
});

beforeEach(() => {
  for (const f of Object.values(q)) f.mockReset();
  q.npo_bapp_count.mockResolvedValue(0);
  q.open_count.mockResolvedValue(0);
  q.bapp_put.mockResolvedValue(true);
});

describe("new banking application", () => {
  it("files the application on the nonprofit the member administers", async () => {
    const res: Response = await call(body(OWN_NPO));

    expect(res.status).toBe(302);
    // counted and written under the nonprofit's account lock, in one transaction
    expect(q.lock).toHaveBeenCalledWith(TX, OWN_NPO);
    expect(q.npo_bapp_count).toHaveBeenCalledWith(OWN_NPO, TX);
    expect(q.open_count).toHaveBeenCalledWith(OWN_NPO, TX, "40000001");
    expect(q.bapp_put).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({ npo_id: OWN_NPO, status: "under-review" })
    );
    expect(q.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "banking-new",
        dedupe: expect.stringMatching(
          new RegExp(`^banking\\.new_${OWN_NPO}_40000001_\\d{4}-\\d{2}-\\d{2}T`)
        ),
        payload: expect.objectContaining({
          npo_id: OWN_NPO,
          bank_id: "40000001",
          bank_summary: "USD account ending in 1234",
          changed_at: q.bapp_put.mock.calls[0]![1].date_created,
          under_review: true,
        }),
      })
    );
  });

  it("answers deploy-skew loader and form requests from old clients cleanly", async () => {
    expect(loader()).toEqual({ step: null });
    const res = await (action as any)({
      request: new Request(`https://app.test/admin/${OWN_NPO}/banking/new`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "intent=send",
      }),
      params: { id: String(OWN_NPO) },
      context: { get: () => undefined },
    });
    expect(res).toEqual({ state: "ok", sent: true, wait_s: 0 });
    expect(q.bapp_put).not.toHaveBeenCalled();
  });

  it("re-sends the notice on a retried submit, which the dedupe id collapses", async () => {
    q.bapp_put.mockResolvedValue(false);
    q.bapp_get.mockResolvedValue({
      id: "40000001",
      npo_id: OWN_NPO,
      status: "under-review",
      bank_summary: "EUR account",
      date_created: "2026-12-09T18:42:00.000Z",
    });

    const res: Response = await call(body(OWN_NPO));

    expect(res.status).toBe(302);
    expect(q.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "banking-new",
        dedupe: `banking.new_${OWN_NPO}_40000001_2026-12-09T184200.000Z`,
        payload: expect.objectContaining({
          npo_id: OWN_NPO,
          bank_id: "40000001",
          bank_summary: "EUR account",
          changed_at: "2026-12-09T18:42:00.000Z",
        }),
      })
    );
  });

  it("lets a retried 10th submit through the method cap", async () => {
    q.npo_bapp_count.mockResolvedValue(10);
    q.bapp_get.mockResolvedValue({
      id: "40000001",
      npo_id: OWN_NPO,
      status: "under-review",
    });

    const res: Response = await call(body(OWN_NPO));

    expect(res.status).toBe(302);
    expect(q.bapp_put).not.toHaveBeenCalled();
    expect(q.enqueue).toHaveBeenCalledOnce();
  });

  it("counts the nonprofit's open bank requests toward the cap", async () => {
    q.npo_bapp_count.mockResolvedValue(8);
    q.open_count.mockResolvedValue(2);

    const res: Response = await call(body(OWN_NPO));

    expect(res.status).toBe(400);
    expect(q.bapp_put).not.toHaveBeenCalled();
    expect(q.enqueue).not.toHaveBeenCalled();
  });

  it("refuses an 11th payout method", async () => {
    q.npo_bapp_count.mockResolvedValue(10);

    const res: Response = await call(body(OWN_NPO));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      message: "You can have up to 10 bank accounts.",
    });
    expect(q.bapp_put).not.toHaveBeenCalled();
  });

  it("refuses a resubmit of a rejected account, pointing to support or other details", async () => {
    q.bapp_put.mockResolvedValue(false);
    q.bapp_get.mockResolvedValue({
      id: "40000001",
      npo_id: OWN_NPO,
      status: "rejected",
    });

    const res: Response = await call(body(OWN_NPO));

    expect(res.status).toBe(409);
    const { message } = await res.json();
    expect(message).toMatch(/was rejected/i);
    expect(message).toMatch(/contact support|different account/i);
    expect(q.enqueue).not.toHaveBeenCalled();
  });

  it.each(["approved", "default"])(
    "refuses a resubmit of an account already %s instead of reporting it filed",
    async (status) => {
      q.bapp_put.mockResolvedValue(false);
      q.bapp_get.mockResolvedValue({ id: "40000001", npo_id: OWN_NPO, status });

      const res: Response = await call(body(OWN_NPO));

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ message: /already on file/i });
      expect(q.enqueue).not.toHaveBeenCalled();
    }
  );

  it("refuses with 409 a recipient already filed by another nonprofit", async () => {
    q.bapp_put.mockResolvedValue(false);
    q.bapp_get.mockResolvedValue({ id: "40000001", npo_id: OTHER_NPO });

    const res: Response = await call(body(OWN_NPO));

    expect(res.status).toBe(409);
    expect(q.enqueue).not.toHaveBeenCalled();
  });

  it.each([
    ["another user's upload", `${STORE}/docs/u-2/statement-xyz.pdf`],
    ["a url off our stores", "https://x.test/s.pdf"],
  ])(
    "refuses a statement that is %s with 400 and writes nothing",
    async (_, url) => {
      const res: Response = await call(body(OWN_NPO, url));

      expect(res.status).toBe(400);
      expect(q.bapp_put).not.toHaveBeenCalled();
      expect(q.enqueue).not.toHaveBeenCalled();
    }
  );

  it("refuses a body naming another nonprofit with 403 and writes nothing", async () => {
    const res: Response = await call(body(OTHER_NPO));

    expect(res.status).toBe(403);
    expect(q.bapp_put).not.toHaveBeenCalled();
    expect(q.enqueue).not.toHaveBeenCalled();
  });

  it("sends the member to the list", async () => {
    const res: Response = await call(body(OWN_NPO));

    expect(res.headers.get("location")).toBe("../banking");
  });
});

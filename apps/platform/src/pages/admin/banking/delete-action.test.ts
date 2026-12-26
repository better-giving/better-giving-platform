import { beforeEach, describe, expect, it, vi } from "vitest";

// --- mocks (hoisted) ---

const q = vi.hoisted(() => ({
  bapp_get: vi.fn(),
  bapp_delete_guarded: vi.fn(),
}));
const enqueue = vi.hoisted(() => vi.fn());

vi.mock("$/pg/queries/banking", () => q);
vi.mock("$/kit/queue", () => ({ enqueue }));
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock()
);
vi.mock("#/.server/toast", async () => {
  const { redirect } = await import("react-router");
  return {
    redirectWithSuccess: vi.fn((url: string) => redirect(url)),
    dataWithError: vi.fn((_d: unknown, msg: string) => ({ error: msg })),
  };
});

// --- imports (after mocks hoisted) ---

import { admin_ctx } from "#/.server/auth";
import { delete_action } from "./delete-action";

const OWN_NPO = 11;
const OTHER_NPO = 22;
const BANK_ID = 7;

const call = () =>
  (delete_action as any)({
    params: { id: String(OWN_NPO), bank_id: String(BANK_ID) },
    context: { get: (k: unknown) => (k === admin_ctx ? OWN_NPO : undefined) },
  });

beforeEach(() => {
  enqueue.mockReset();
  q.bapp_get.mockReset();
  q.bapp_delete_guarded.mockReset();
  q.bapp_delete_guarded.mockResolvedValue("deleted");
});

describe("delete payout method", () => {
  it("tells the admin a method gone after the check is not found", async () => {
    q.bapp_get.mockResolvedValue({ id: String(BANK_ID), npo_id: OWN_NPO });
    q.bapp_delete_guarded.mockResolvedValue("not_found");

    const res = await call();

    expect(res).toEqual({ error: expect.stringMatching(/not found/i) });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("deletes a method of the member's own nonprofit and tells its people which", async () => {
    q.bapp_get.mockResolvedValue({
      id: String(BANK_ID),
      npo_id: OWN_NPO,
      bank_summary: "USD account ending in 4417",
    });

    const res: Response = await call();

    expect(res.status).toBe(302);
    expect(q.bapp_delete_guarded).toHaveBeenCalledWith(
      String(BANK_ID),
      OWN_NPO
    );
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "banking-deleted",
        dedupe: expect.stringMatching(
          new RegExp(
            `^banking\\.deleted_${OWN_NPO}_${BANK_ID}_\\d{4}-\\d{2}-\\d{2}T`
          )
        ),
        payload: {
          npo_id: OWN_NPO,
          bank_id: String(BANK_ID),
          bank_summary: "USD account ending in 4417",
          changed_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        },
      })
    );
  });

  it("refuses the default while another method is approved", async () => {
    q.bapp_get.mockResolvedValue({ id: String(BANK_ID), npo_id: OWN_NPO });
    q.bapp_delete_guarded.mockResolvedValue("refused");

    const res = await call();

    expect(res).toEqual({
      error: expect.stringMatching(/another payout method as default/i),
    });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("tells the admin another nonprofit's method is not found and deletes nothing", async () => {
    q.bapp_get.mockResolvedValue({ id: String(BANK_ID), npo_id: OTHER_NPO });

    const res = await call();

    expect(res).toEqual({ error: expect.stringMatching(/not found/i) });
    expect(q.bapp_delete_guarded).not.toHaveBeenCalled();
  });

  it("tells the admin a method that does not exist is not found", async () => {
    q.bapp_get.mockResolvedValue(undefined);

    const res = await call();

    expect(res).toEqual({ error: expect.stringMatching(/not found/i) });
    expect(q.bapp_delete_guarded).not.toHaveBeenCalled();
  });
});

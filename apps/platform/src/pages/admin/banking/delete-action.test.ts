import { beforeEach, describe, expect, it, vi } from "vitest";

// --- mocks (hoisted) ---

const q = vi.hoisted(() => ({
  bapp_get: vi.fn(),
  bapp_delete_guarded: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock("$/pg/queries/banking", () => ({
  bapp_get: q.bapp_get,
  bapp_delete_guarded: q.bapp_delete_guarded,
}));
vi.mock("$/kit/queue", () => ({ enqueue: q.enqueue }));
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
  q.bapp_get.mockReset();
  q.enqueue.mockReset();
  q.bapp_delete_guarded.mockReset();
  q.bapp_delete_guarded.mockResolvedValue("deleted");
});

describe("delete payout method", () => {
  it("tells the admin a method gone after the check is not found", async () => {
    q.bapp_get.mockResolvedValue({ id: String(BANK_ID), npo_id: OWN_NPO });
    q.bapp_delete_guarded.mockResolvedValue("not_found");

    const res = await call();

    expect(res).toEqual({ error: expect.stringMatching(/not found/i) });
  });

  it("deletes a method of the member's own nonprofit", async () => {
    q.bapp_get.mockResolvedValue({ id: String(BANK_ID), npo_id: OWN_NPO });

    const res: Response = await call();

    expect(res.status).toBe(302);
    expect(q.bapp_delete_guarded).toHaveBeenCalledWith(
      String(BANK_ID),
      OWN_NPO
    );
    expect(q.enqueue).not.toHaveBeenCalled();
  });

  it("refuses the default while another method is approved", async () => {
    q.bapp_get.mockResolvedValue({ id: String(BANK_ID), npo_id: OWN_NPO });
    q.bapp_delete_guarded.mockResolvedValue("refused");

    const res = await call();

    expect(res).toEqual({
      error: expect.stringMatching(/another payout method as default/i),
    });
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

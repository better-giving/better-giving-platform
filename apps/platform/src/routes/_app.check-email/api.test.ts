import { beforeEach, describe, expect, it, vi } from "vitest";
import { doc_args } from "$/__tests__/fixtures/route-args";

const request_login_link = vi.hoisted(() => vi.fn());
const verify_turnstile = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ ok: true })
);

vi.mock("#/.server/auth", () => ({
  get_session: vi.fn(async () => ({ user: undefined })),
}));
vi.mock("#/.server/auth/login-link", () => ({ request_login_link }));
vi.mock("$/turnstile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("$/turnstile")>()),
  verify_turnstile,
}));

import { TURNSTILE_FIELD } from "@/turnstile";
import { action } from "./api";

const post = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return new Request("https://better.giving/check-email", {
    method: "POST",
    body: fd,
  });
};

beforeEach(() => {
  request_login_link.mockReset();
  verify_turnstile.mockReset();
  verify_turnstile.mockResolvedValue({ ok: true });
});

describe("/check-email resend action", () => {
  it("resends the login link when Turnstile passes", async () => {
    const request = post({
      email: "lead@example.org",
      redirect: "/register/welcome?referrer=ABC123",
      [TURNSTILE_FIELD]: "tok_ok",
    });
    const res = await action({ ...doc_args(request) } as any);

    expect(res).toEqual({ time_remaining: 30 });
    expect(verify_turnstile).toHaveBeenCalledWith(
      expect.objectContaining({
        token: "tok_ok",
        action: "resend-login-link",
      })
    );
    expect(request_login_link).toHaveBeenCalledExactlyOnceWith({
      email: "lead@example.org",
      redirect_to: "/register/welcome?referrer=ABC123",
      headers: request.headers,
    });
  });

  it("refuses with 403 and sends nothing when Turnstile fails", async () => {
    verify_turnstile.mockResolvedValueOnce({ ok: false, reason: "rejected" });

    const res = (await action({
      ...doc_args(post({ email: "lead@example.org" })),
    } as any)) as { data?: { error?: string }; init?: { status?: number } };

    expect(res.init?.status).toBe(403);
    expect(res.data?.error).toBe("Security check failed. Try again.");
    expect(request_login_link).not.toHaveBeenCalled();
  });
});

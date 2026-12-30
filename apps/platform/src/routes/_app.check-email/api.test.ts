import { beforeEach, describe, expect, it, vi } from "vitest";
import { doc_args } from "$/__tests__/fixtures/route-args";

const get_session = vi.hoisted(() =>
  vi.fn(async () => ({
    user: undefined as { emailVerified?: boolean } | undefined,
  }))
);
const request_login_link = vi.hoisted(() => vi.fn());
const verify_turnstile = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ ok: true })
);

vi.mock("#/.server/auth", () => ({ get_session }));
vi.mock("#/.server/auth/login-link", () => ({ request_login_link }));
vi.mock("$/turnstile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("$/turnstile")>()),
  verify_turnstile,
}));

import { TURNSTILE_FIELD } from "@/turnstile";
import { action, loader } from "./api";

const post = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return new Request("https://better.giving/check-email", {
    method: "POST",
    body: fd,
  });
};

beforeEach(() => {
  get_session.mockReset();
  get_session.mockResolvedValue({ user: undefined });
  request_login_link.mockReset();
  verify_turnstile.mockReset();
  verify_turnstile.mockResolvedValue({ ok: true });
});

describe("/check-email loader", () => {
  it("sends a verified user to /dashboard", async () => {
    get_session.mockResolvedValueOnce({ user: { emailVerified: true } });
    const request = new Request(
      "https://better.giving/check-email?email=lead@example.org"
    );

    const res = (await loader({ ...doc_args(request) } as any)) as Response;

    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/dashboard");
  });

  it("keeps an unverified user on the resend form", async () => {
    get_session.mockResolvedValueOnce({ user: { emailVerified: false } });
    const request = new Request(
      "https://better.giving/check-email?email=lead@example.org"
    );

    const res = await loader({ ...doc_args(request) } as any);

    expect(res).toEqual({
      email: "lead@example.org",
      redirect_to: "",
      stale: false,
    });
  });

  it("sends a visitor without an email to /signup", async () => {
    const request = new Request("https://better.giving/check-email");

    const res = (await loader({ ...doc_args(request) } as any)) as Response;

    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/signup");
  });

  it("hands a dead link's address and return page to the resend form", async () => {
    const query = new URLSearchParams({
      email: "lead+giving@example.org",
      redirect: "/register/welcome?referrer=ABC123",
      stale: "1",
      // appended by `/magic-link/verify`
      error: "INVALID_TOKEN",
    });
    const request = new Request(`https://better.giving/check-email?${query}`);

    const res = await loader({ ...doc_args(request) } as any);

    expect(res).toEqual({
      email: "lead+giving@example.org",
      redirect_to: "/register/welcome?referrer=ABC123",
      stale: true,
    });
  });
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

import { beforeEach, describe, expect, it, vi } from "vitest";
import { doc_args } from "#/__tests__/fixtures/route-args";

const sign_in_email = vi.hoisted(() => vi.fn());
const sign_in_social = vi.hoisted(() => vi.fn());
const select = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("user lookup down");
  })
);
const user_npos = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("membership lookup down");
  })
);

vi.mock("$/pg/db", () => ({
  db: { select },
}));
vi.mock("$/pg/queries/user", () => ({ user_npos }));
vi.mock("#/.server/auth", () => ({
  auth: { api: { signInEmail: sign_in_email, signInSocial: sign_in_social } },
  get_session: vi.fn(async () => ({ user: undefined })),
  request_password_reset: vi.fn(),
}));
vi.mock("#/.server/auth/login-link", () => ({
  check_email_url: vi.fn(),
  request_login_link: vi.fn(),
}));
vi.mock("#/errors/report", () => ({ report_error: vi.fn() }));
vi.mock("$/turnstile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("$/turnstile")>()),
  verify_turnstile: vi.fn().mockResolvedValue({ ok: true }),
}));

import { action } from "./route";

const EMAIL = "someone@example.com";
const COOKIES = [
  "session_token=a; Max-Age=2592000; Path=/; HttpOnly",
  "session_data=b; Max-Age=300; Path=/; HttpOnly",
];

const password_sign_in = (redirect?: string) => {
  sign_in_email.mockResolvedValue(
    new Response(null, {
      status: 200,
      headers: COOKIES.map((c): [string, string] => ["set-cookie", c]),
    })
  );
  const body = new FormData();
  body.set("username", EMAIL);
  body.set("password", "any-password-1");
  const url = redirect
    ? `https://app.test/login?redirect=${encodeURIComponent(redirect)}`
    : "https://app.test/login";
  return action({
    ...doc_args(new Request(url, { method: "POST", body })),
  } as any);
};

beforeEach(() => {
  select.mockClear();
  user_npos.mockClear();
  sign_in_social.mockClear();
});

describe("password sign-in when the user lookup throws", () => {
  it("redirects to the asked path and forwards each sign-in cookie on its own", async () => {
    const res = await password_sign_in("/dashboard");
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(302);
    expect((res as Response).headers.get("location")).toBe("/dashboard");
    expect((res as Response).headers.getSetCookie()).toEqual(COOKIES);
    expect(select).not.toHaveBeenCalled();
    expect(user_npos).not.toHaveBeenCalled();
  });

  it("returns the error response when no path was asked", async () => {
    const res = await password_sign_in();
    expect(res).not.toBeInstanceOf(Response);
    expect(res).toMatchObject({ data: null, init: { status: 500 } });
    expect(select).toHaveBeenCalled();
  });
});

describe("google sign-in", () => {
  it("forwards each sign-in cookie on its own", async () => {
    sign_in_social.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: [
          ["location", "https://accounts.google.com/o/oauth2/auth"],
          ...COOKIES.map((c): [string, string] => ["set-cookie", c]),
        ],
      })
    );
    const body = new FormData();
    body.set("intent", "oauth");
    const res = await action({
      ...doc_args(
        new Request("https://app.test/login", { method: "POST", body })
      ),
    } as any);
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(302);
    expect((res as Response).headers.getSetCookie()).toEqual(COOKIES);
  });
});

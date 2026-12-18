import { beforeEach, describe, expect, it, vi } from "vitest";

const find_verification = vi.hoisted(() => vi.fn());
const reset_password = vi.hoisted(() => vi.fn());
const request_password_reset = vi.hoisted(() => vi.fn());
const verify_turnstile = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ ok: true })
);
vi.mock("#/.server/auth", () => ({
  auth: {
    $context: Promise.resolve({
      internalAdapter: { findVerificationValue: find_verification },
    }),
    api: { resetPassword: reset_password },
  },
  request_password_reset,
}));
vi.mock("$/turnstile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("$/turnstile")>()),
  verify_turnstile,
}));

import { action, loader } from "./api";
import { headers as route_headers, meta as route_meta } from "./route";

const thrown = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (e) {
    return e as Response;
  }
  throw new Error("loader did not throw");
};

const call = (request: Request, url: URL) =>
  loader({ request, url, params: {} } as never);

beforeEach(() => {
  find_verification.mockReset();
  reset_password.mockReset();
  request_password_reset.mockReset();
  verify_turnstile.mockReset();
  verify_turnstile.mockResolvedValue({ ok: true });
});

const expect_private = (res: Response) => {
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(res.headers.get("x-robots-tag")).toBe("noindex");
};

describe("reset link that expired", () => {
  const q = "type=set-password&email=a%40b.co&token=t1&error=INVALID_TOKEN";

  it("sends the visitor to the expired step without the token", async () => {
    const href = `https://x/login/reset?${q}`;
    const res = await thrown(() => call(new Request(href), new URL(href)));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "/login/reset?type=expired&email=a%40b.co"
    );
    expect_private(res);
  });

  it("redirects a data request to the same place as the document", async () => {
    // a client navigation arrives raw: `.data` suffix and `_routes` left in
    const raw = new Request(
      `https://x/login/reset.data?${q}&_routes=routes%2F_app.login_.reset`
    );
    const res = await thrown(() =>
      call(raw, new URL(`https://x/login/reset?${q}`))
    );
    expect(res.headers.get("location")).toBe(
      "/login/reset?type=expired&email=a%40b.co"
    );
    expect_private(res);
  });

  it("redirects a direct link whose token is unknown or expired", async () => {
    const href =
      "https://x/login/reset?type=set-password&email=a%40b.co&token=dead-tok";
    find_verification.mockResolvedValueOnce(null);
    const missing = await thrown(() => call(new Request(href), new URL(href)));
    expect(missing.status).toBe(302);
    expect(missing.headers.get("location")).toBe(
      "/login/reset?type=expired&email=a%40b.co"
    );
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(missing.headers.get("referrer-policy")).toBe("no-referrer");
    expect(missing.headers.get("x-robots-tag")).toBe("noindex");
    expect(find_verification).toHaveBeenCalledWith("reset-password:dead-tok");

    find_verification.mockResolvedValueOnce({
      expiresAt: new Date(Date.now() - 1000),
    });
    const stale = await thrown(() => call(new Request(href), new URL(href)));
    expect(stale.status).toBe(302);
    expect(stale.headers.get("location")).toBe(
      "/login/reset?type=expired&email=a%40b.co"
    );
    expect_private(stale);
  });

  it("keeps a direct link whose token is live", async () => {
    const href =
      "https://x/login/reset?type=set-password&email=a%40b.co&token=live-tok";
    find_verification.mockResolvedValueOnce({
      expiresAt: new Date(Date.now() + 60_000),
    });
    const data = await call(new Request(href), new URL(href));
    expect(data).toEqual({
      redirect: "/",
      step: { type: "set-password", email: "a@b.co", token: "live-tok" },
    });
  });

  it("strips token and sets private headers on action redirects", async () => {
    const init_url = new URL(
      "https://x/login/reset?token=stale-tok&error=INVALID_TOKEN"
    );
    const init_fd = new FormData();
    init_fd.set("email", "a@b.co");
    request_password_reset.mockResolvedValueOnce(undefined);
    const init_res = (await action({
      request: new Request(init_url, { method: "POST", body: init_fd }),
      url: init_url,
      params: {},
    } as never)) as Response;
    expect(init_res.status).toBe(302);
    expect(init_res.headers.get("location")).toBe(
      "/login/reset?type=set-password&email=a%40b.co"
    );
    expect_private(init_res);

    const confirm_url = new URL(
      "https://x/login/reset?type=set-password&email=a%40b.co&token=live-tok"
    );
    const confirm_fd = new FormData();
    confirm_fd.set("intent", "confirm");
    confirm_fd.set("username", "a@b.co");
    confirm_fd.set("token", "live-tok");
    confirm_fd.set("password", "ValidPass1!");
    confirm_fd.set("password_confirmation", "ValidPass1!");
    reset_password.mockResolvedValueOnce({ status: true });
    const ok_res = (await action({
      request: new Request(confirm_url, { method: "POST", body: confirm_fd }),
      url: confirm_url,
      params: {},
    } as never)) as Response;
    expect(ok_res.status).toBe(302);
    expect(ok_res.headers.get("location")).toBe(
      "/login/reset?type=success&email=a%40b.co"
    );
    expect_private(ok_res);

    const fail_fd = new FormData();
    fail_fd.set("intent", "confirm");
    fail_fd.set("username", "a@b.co");
    fail_fd.set("token", "stale-tok");
    fail_fd.set("password", "ValidPass1!");
    fail_fd.set("password_confirmation", "ValidPass1!");
    reset_password.mockRejectedValueOnce(new Error("INVALID_TOKEN"));
    const fail_res = (await action({
      request: new Request(confirm_url, { method: "POST", body: fail_fd }),
      url: confirm_url,
      params: {},
    } as never)) as Response;
    expect(fail_res.status).toBe(302);
    expect(fail_res.headers.get("location")).toBe(
      "/login/reset?type=expired&email=a%40b.co"
    );
    expect_private(fail_res);

    // pre-deploy pages still post `email` rather than `username`
    const legacy_fail_fd = new FormData();
    legacy_fail_fd.set("intent", "confirm");
    legacy_fail_fd.set("email", "legacy@b.co");
    legacy_fail_fd.set("token", "stale-tok");
    legacy_fail_fd.set("password", "ValidPass1!");
    legacy_fail_fd.set("password_confirmation", "ValidPass1!");
    reset_password.mockRejectedValueOnce(new Error("INVALID_TOKEN"));
    const legacy_fail_res = (await action({
      request: new Request(confirm_url, {
        method: "POST",
        body: legacy_fail_fd,
      }),
      url: confirm_url,
      params: {},
    } as never)) as Response;
    expect(legacy_fail_res.status).toBe(302);
    expect(legacy_fail_res.headers.get("location")).toBe(
      "/login/reset?type=expired&email=legacy%40b.co"
    );
    expect_private(legacy_fail_res);
  });

  it("marks document responses no-store, no-referrer, and noindex", () => {
    const h = new Headers((route_headers as () => HeadersInit)());
    expect(h.get("cache-control")).toBe("no-store");
    expect(h.get("referrer-policy")).toBe("no-referrer");
    expect(h.get("x-robots-tag")).toBe("noindex");
    expect((route_meta as () => unknown[])()).toContainEqual({
      name: "robots",
      content: "noindex",
    });
  });

  it("blocks password reset emails when Turnstile fails and forwards token and action", async () => {
    verify_turnstile.mockResolvedValueOnce({ ok: false, reason: "rejected" });
    const init_url = new URL("https://x/login/reset");
    const init_fd = new FormData();
    init_fd.set("email", "a@b.co");
    init_fd.set("cf-turnstile-response", "tok_reset");
    const init_res = (await action({
      request: new Request(init_url, { method: "POST", body: init_fd }),
      url: init_url,
      params: {},
    } as never)) as { errors?: { email?: { message?: string } } };

    expect(verify_turnstile).toHaveBeenCalledWith(
      expect.objectContaining({
        token: "tok_reset",
        action: "password-reset",
      })
    );
    expect(init_res.errors?.email?.message).toBe(
      "Security check failed. Try again."
    );
    expect(request_password_reset).not.toHaveBeenCalled();
  });

  it("does not gate password reset confirmation on Turnstile", async () => {
    const confirm_url = new URL("https://x/login/reset");
    const confirm_fd = new FormData();
    confirm_fd.set("intent", "confirm");
    confirm_fd.set("token", "valid-tok");
    confirm_fd.set("password", "ValidPass1!");
    confirm_fd.set("password_confirmation", "ValidPass1!");
    reset_password.mockResolvedValueOnce(undefined);
    const confirm_res = (await action({
      request: new Request(confirm_url, { method: "POST", body: confirm_fd }),
      url: confirm_url,
      params: {},
    } as never)) as Response;

    expect(confirm_res.status).toBe(302);
    expect(verify_turnstile).not.toHaveBeenCalled();
  });
});

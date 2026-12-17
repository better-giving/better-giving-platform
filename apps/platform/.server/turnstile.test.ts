import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const report_error = vi.hoisted(() => vi.fn());
vi.mock("#/errors/report", () => ({ report_error }));

import { TURNSTILE_FIELD, TURNSTILE_TEST_SECRET_PASS } from "@/turnstile";
import {
  MAX_TURNSTILE_TOKEN_LENGTH,
  read_turnstile_token,
  SITEVERIFY_URL,
  verify_turnstile,
} from "./turnstile";

const fetch_mock = vi.fn();
vi.stubGlobal("fetch", fetch_mock);

const req = (
  url = "https://better.giving/signup",
  headers: Record<string, string> = {}
) => new Request(url, { method: "POST", headers });

const siteverify_response = (body: object, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  fetch_mock.mockReset();
  report_error.mockReset();
  vi.stubEnv("TURNSTILE_SECRET_KEY", "live-secret-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("read_turnstile_token", () => {
  test("reads a plain FormData token", () => {
    const fd = new FormData();
    fd.set(TURNSTILE_FIELD, "  tok_plain_123  ");
    expect(read_turnstile_token(fd)).toBe("tok_plain_123");
  });

  test("unwraps a remix-hook-form JSON-stringified token", () => {
    const fd = new FormData();
    fd.set(TURNSTILE_FIELD, JSON.stringify("tok_rhf_456"));
    expect(read_turnstile_token(fd)).toBe("tok_rhf_456");
  });

  test("returns empty string when absent or non-string", () => {
    const fd = new FormData();
    expect(read_turnstile_token(fd)).toBe("");
    fd.set(TURNSTILE_FIELD, new Blob(["x"]));
    expect(read_turnstile_token(fd)).toBe("");
  });
});

describe("verify_turnstile", () => {
  test("accepts a valid token with matching hostname and action and forwards cf-connecting-ip", async () => {
    fetch_mock.mockResolvedValueOnce(
      siteverify_response({
        success: true,
        hostname: "better.giving",
        action: "signup",
      })
    );

    const res = await verify_turnstile({
      token: "valid-token",
      request: req("https://better.giving/signup", {
        "cf-connecting-ip": "198.51.100.42",
      }),
      action: "signup",
    });

    expect(res).toEqual({ ok: true });
    expect(fetch_mock).toHaveBeenCalledTimes(1);
    const [url, init] = fetch_mock.mock.calls[0]!;
    expect(url).toBe(SITEVERIFY_URL);
    expect(init.method).toBe("POST");
    const params = init.body as URLSearchParams;
    expect(params.get("secret")).toBe("live-secret-key");
    expect(params.get("response")).toBe("valid-token");
    expect(params.get("remoteip")).toBe("198.51.100.42");
    expect(params.has("idempotency_key")).toBe(false);
    expect(report_error).not.toHaveBeenCalled();
  });

  test("rejects missing, blank, or oversized tokens without calling siteverify", async () => {
    for (const token of [
      undefined,
      null,
      "",
      "   ",
      "a".repeat(MAX_TURNSTILE_TOKEN_LENGTH + 1),
    ]) {
      const res = await verify_turnstile({ token, request: req() });
      expect(res).toEqual({ ok: false, reason: "missing" });
    }
    expect(fetch_mock).not.toHaveBeenCalled();
  });

  test("fails closed and reports when TURNSTILE_SECRET_KEY is absent", async () => {
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    const res = await verify_turnstile({
      token: "tok",
      request: req(),
      action: "login",
    });

    expect(res).toEqual({ ok: false, reason: "misconfigured" });
    expect(fetch_mock).not.toHaveBeenCalled();
    expect(report_error).toHaveBeenCalledTimes(1);
  });

  test("rejects when Cloudflare returns success: false", async () => {
    fetch_mock.mockResolvedValueOnce(
      siteverify_response({
        success: false,
        "error-codes": ["timeout-or-duplicate"],
      })
    );

    const res = await verify_turnstile({
      token: "spent-token",
      request: req(),
      action: "login",
    });

    expect(res).toEqual({
      ok: false,
      reason: "rejected",
      codes: ["timeout-or-duplicate"],
    });
    expect(report_error).not.toHaveBeenCalled();
  });

  test("reports misconfigured when Cloudflare rejects the secret key", async () => {
    fetch_mock.mockResolvedValueOnce(
      siteverify_response({
        success: false,
        "error-codes": ["invalid-input-secret"],
      })
    );

    const res = await verify_turnstile({
      token: "tok",
      request: req(),
      action: "login",
    });

    expect(res).toEqual({
      ok: false,
      reason: "misconfigured",
      codes: ["invalid-input-secret"],
    });
    expect(report_error).toHaveBeenCalledTimes(1);
  });

  test("rejects when siteverify hostname does not match the request host", async () => {
    fetch_mock.mockResolvedValueOnce(
      siteverify_response({
        success: true,
        hostname: "evil.example",
        action: "signup",
      })
    );

    const res = await verify_turnstile({
      token: "cross-host-token",
      request: req("https://better.giving/signup"),
      action: "signup",
    });

    expect(res).toEqual({ ok: false, reason: "rejected" });
  });

  test("rejects when siteverify action does not match expected action", async () => {
    fetch_mock.mockResolvedValueOnce(
      siteverify_response({
        success: true,
        hostname: "better.giving",
        action: "newsletter",
      })
    );

    const res = await verify_turnstile({
      token: "cross-action-token",
      request: req("https://better.giving/login"),
      action: "login",
    });

    expect(res).toEqual({ ok: false, reason: "rejected" });
  });

  test("accepts Cloudflare's official dummy test secret when siteverify returns example.com", async () => {
    vi.stubEnv("TURNSTILE_SECRET_KEY", TURNSTILE_TEST_SECRET_PASS);
    fetch_mock.mockResolvedValueOnce(
      siteverify_response({
        success: true,
        hostname: "example.com",
        action: "",
      })
    );

    const res = await verify_turnstile({
      token: "XXXX.DUMMY.TOKEN.XXXX",
      request: req("http://localhost:4200/signup"),
      action: "signup",
    });

    expect(res).toEqual({ ok: true });
  });

  test("fails closed and reports on network error, non-2xx status, or invalid JSON", async () => {
    fetch_mock.mockRejectedValueOnce(new Error("network down"));
    expect(
      await verify_turnstile({ token: "tok", request: req(), action: "login" })
    ).toEqual({ ok: false, reason: "unavailable" });

    fetch_mock.mockResolvedValueOnce(
      new Response("bad gateway", { status: 502 })
    );
    expect(
      await verify_turnstile({ token: "tok", request: req(), action: "login" })
    ).toEqual({ ok: false, reason: "unavailable" });

    fetch_mock.mockResolvedValueOnce(new Response("not-json", { status: 200 }));
    expect(
      await verify_turnstile({ token: "tok", request: req(), action: "login" })
    ).toEqual({ ok: false, reason: "unavailable" });

    expect(report_error).toHaveBeenCalledTimes(3);
  });
});

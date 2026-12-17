import { client_ip } from "#/.server/auth/rate-limit";
import { report_error } from "#/errors/report";
import {
  TURNSTILE_ERROR_MSG,
  TURNSTILE_FIELD,
  TURNSTILE_TEST_SECRET_PASS,
} from "@/turnstile";

export { TURNSTILE_ERROR_MSG, TURNSTILE_FIELD };

export const SITEVERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export const TURNSTILE_TIMEOUT_MS = 5_000;

/** Cloudflare documents 2048 characters as the maximum Turnstile token length. */
export const MAX_TURNSTILE_TOKEN_LENGTH = 2048;

export type TurnstileFailureReason =
  | "missing"
  | "rejected"
  | "misconfigured"
  | "unavailable";

export type TurnstileResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: TurnstileFailureReason;
      readonly codes?: readonly string[];
    };

interface SiteverifyPayload {
  success?: unknown;
  hostname?: unknown;
  action?: unknown;
  "error-codes"?: unknown;
}

/**
 * Reads the Turnstile token from either a plain FormData submission or a
 * remix-hook-form submission where `submitData` JSON-stringified strings.
 */
export function read_turnstile_token(fd: FormData): string {
  const raw = fd.get(TURNSTILE_FIELD);
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed.trim();
    } catch {
      // keep raw trimmed value
    }
  }
  return trimmed;
}

export interface VerifyTurnstileInput {
  token: string | null | undefined;
  request: Request;
  /** Expected Turnstile widget `action` label; prevents cross-form replay. */
  action?: string;
  /** Optional secret override for unit tests; defaults to TURNSTILE_SECRET_KEY. */
  secret?: string;
}

/**
 * Verifies a single-use Cloudflare Turnstile token against siteverify.
 *
 * Fails closed on every error (missing secret, missing token, network timeout,
 * non-2xx status, hostname mismatch, or action mismatch). Intentionally sends
 * no `idempotency_key` so single-use tokens cannot be replayed.
 */
export async function verify_turnstile(
  input: VerifyTurnstileInput
): Promise<TurnstileResult> {
  const secret = (input.secret ?? process.env.TURNSTILE_SECRET_KEY)?.trim();
  if (!secret) {
    report_error(new Error("TURNSTILE_SECRET_KEY is not configured"), {
      action: input.action,
    });
    return { ok: false, reason: "misconfigured" };
  }

  const token = input.token?.trim() ?? "";
  if (!token || token.length > MAX_TURNSTILE_TOKEN_LENGTH) {
    return { ok: false, reason: "missing" };
  }

  const form = new URLSearchParams();
  form.set("secret", secret);
  form.set("response", token);
  const ip = client_ip(input.request.headers);
  if (ip) form.set("remoteip", ip);

  let res: Response;
  try {
    res = await fetch(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
    });
  } catch (err) {
    report_error(err, { during: "turnstile siteverify", action: input.action });
    return { ok: false, reason: "unavailable" };
  }

  if (!res.ok) {
    report_error(
      new Error(`turnstile siteverify returned HTTP ${res.status}`),
      {
        during: "turnstile siteverify",
        action: input.action,
      }
    );
    return { ok: false, reason: "unavailable" };
  }

  let body: SiteverifyPayload;
  try {
    body = (await res.json()) as SiteverifyPayload;
  } catch (err) {
    report_error(err, {
      during: "turnstile siteverify parse",
      action: input.action,
    });
    return { ok: false, reason: "unavailable" };
  }

  const codes = Array.isArray(body["error-codes"])
    ? body["error-codes"].filter((c): c is string => typeof c === "string")
    : undefined;

  if (body.success !== true) {
    if (codes?.includes("invalid-input-secret")) {
      report_error(new Error("TURNSTILE_SECRET_KEY rejected by Cloudflare"), {
        action: input.action,
      });
      return { ok: false, reason: "misconfigured", codes };
    }
    return { ok: false, reason: "rejected", codes };
  }

  const verified_host =
    typeof body.hostname === "string" ? body.hostname.toLowerCase() : "";
  const is_dummy_pass =
    secret === TURNSTILE_TEST_SECRET_PASS && verified_host === "example.com";

  if (!is_dummy_pass) {
    const expected_host = new URL(input.request.url).hostname.toLowerCase();
    if (!verified_host || verified_host !== expected_host) {
      return { ok: false, reason: "rejected" };
    }
    if (input.action && body.action !== input.action) {
      return { ok: false, reason: "rejected" };
    }
  }

  return { ok: true };
}

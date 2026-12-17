/** Standard form field name Cloudflare Turnstile writes and reads. */
export const TURNSTILE_FIELD = "cf-turnstile-response";

/** Plain user-facing error shown when a Turnstile check fails or expires. */
export const TURNSTILE_ERROR_MSG = "Security check failed. Please try again.";

/** Official Cloudflare Turnstile script URL in explicit render mode. */
export const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** Cloudflare's documented always-pass dummy secret key for local/test runs. */
export const TURNSTILE_TEST_SECRET_PASS = "1x0000000000000000000000000000000AA";

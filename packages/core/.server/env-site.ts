// the secrets apps/platform's worker can't start without and apps/partner-api's
// must not hold. they sit apart from ./env, which both load, because loading a
// module requires every key it marks `required`. partner-api's
// app-imports.test.ts fails when any of its code reaches this file.
import { required } from "./env-required";

// the signing secrets are checked where they are produced so a miss names
// itself. an absent one is otherwise silent: `secrets: [undefined]` is a
// non-empty array, so react-router reads the cookie as signed and no warning
// fires — the miss lands later and elsewhere as `DataError: HMAC key data must
// not be empty` out of `crypto.subtle.importKey`.
export const session_secret = required(
  "APP_SESSION_SECRET",
  process.env.APP_SESSION_SECRET
);
export const cookie_secret = required(
  "APP_COOKIE_SECRET",
  process.env.APP_COOKIE_SECRET
);

// trimmed: a pasted trailing newline fails every signature, silently
export const nowpayments_ipn_secret = required(
  "NOWPAYMENTS_IPN_SECRET",
  process.env.NOWPAYMENTS_IPN_SECRET?.trim()
);

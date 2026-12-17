import { is_dummy_turnstile_key } from "@/turnstile";
import type { TAlchemyChainId } from "./alchemy-webhook/types";

// opaque deployment tag used only for alert sender labels and error-tracker
// environment tags — never branch behavior on it.
export const stage = process.env.STAGE;

const allow_test_keys = process.env.ALLOW_TEST_KEYS === "on";

// the value is passed in rather than looked up by name: the browser test
// bundle gets these as per-key `process.env.X` defines (vite.config.ts), and a
// define only replaces that exact spelling. `process.env[name]` would match
// only the `process.env: {}` catch-all beside them, so every key would read
// undefined and every `required` call would throw.
const required = (name: string, value: string | undefined): string => {
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

// trailing slashes stripped: every consumer appends "/path"
export const base_url = required("BASE_URL", process.env.BASE_URL).replace(
  /\/+$/,
  ""
);

// bare domain hosted sites live under (e.g. "better.giving", "better-giving.dev")
const BARE_DOMAIN_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/;
const raw_site_domain = required(
  "SITE_DOMAIN",
  process.env.SITE_DOMAIN?.trim()
).toLowerCase();
if (!BARE_DOMAIN_RE.test(raw_site_domain)) {
  throw new Error("SITE_DOMAIN must be a bare domain");
}
export const site_domain = raw_site_domain;

// the app's own crypto keys, checked where they are produced so a miss names
// itself. an absent signing secret is otherwise silent: `secrets: [undefined]`
// is a non-empty array, so react-router reads the cookie as signed and no
// warning fires — the miss lands later and elsewhere as `DataError: HMAC key
// data must not be empty` out of `crypto.subtle.importKey`.
// this runs on every server boot; `check_env` only guards build and dev.
const auth_rate_limit = process.env.AUTH_RATE_LIMIT !== "off";
if (!allow_test_keys && !auth_rate_limit) {
  throw new Error("AUTH_RATE_LIMIT cannot be off when ALLOW_TEST_KEYS is off");
}

export const app = {
  slug: process.env.APP_SLUG,
  npo_id: process.env.APP_NPO_ID,
  api_encryption_key: required(
    "APP_API_ENCRYPTION_KEY",
    process.env.APP_API_ENCRYPTION_KEY
  ),
  session_secret: required(
    "APP_SESSION_SECRET",
    process.env.APP_SESSION_SECRET
  ),
  cookie_secret: required("APP_COOKIE_SECRET", process.env.APP_COOKIE_SECRET),
  // optional shared credential for agent donate calls. when a request presents
  // it, the hourly cap is per token; otherwise it is per trusted client address.
  agent_donation_token: process.env.AGENT_DONATION_TOKEN,
  // optional. absent (or blank) leaves the agent IRS fallback off. never call
  // the Nonprofits API without it — a missing key is not an anonymous client.
  nonprofits_api_key: process.env.NONPROFITS_API_KEY,
  // whether the cookie consent banner and third-party tracking scripts load
  cookie_consent: process.env.COOKIE_CONSENT === "on",
  // whether Better Auth's built-in /api/auth/* rate limiter runs (on by default)
  auth_rate_limit,
} as const;

export const ai_gateway = {
  id: process.env.AI_GATEWAY_ID?.trim() || undefined,
} as const;

const anvil_test_mode = process.env.ANVIL_TEST_MODE === "on";
if (!allow_test_keys && anvil_test_mode) {
  throw new Error("ANVIL_TEST_MODE cannot be on when ALLOW_TEST_KEYS is off");
}

export const anvil = {
  api_key: process.env.ANVIL_API_KEY,
  fsa_template_id: process.env.ANVIL_FSA_TEMPLATE_ID,
  org_slug: process.env.ANVIL_ORG_SLUG,
  test_mode: anvil_test_mode,
  webhook_token: process.env.ANVIL_WEBHOOK_TOKEN,
} as const;

export const better_auth = {
  api_key: process.env.BETTER_AUTH_API_KEY,
} as const;

export const blob = {
  // the public origin of the uploads bucket's `u/` uploads: uploads are written
  // through it (blob-store.ts) and connector photo links saved on it are
  // recognised (connector/campaign-writes.ts).
  public_base_url: process.env.UPLOADS_PUBLIC_URL,
} as const;

// optional: a chain without its key fails only its own webhook, which 500s
export const alchemy_signing_key = {
  "eth-mainnet": process.env.ALCHEMY_SIGNING_KEY_ETH_MAINNET,
  "bnb-mainnet": process.env.ALCHEMY_SIGNING_KEY_BNB_MAINNET,
} as const satisfies Record<TAlchemyChainId, string | undefined>;

const chariot_api_url = process.env.CHARIOT_API_URL;
if (
  !allow_test_keys &&
  chariot_api_url &&
  URL.parse(chariot_api_url.trim())?.hostname.includes("sandbox")
) {
  throw new Error(
    "CHARIOT_API_URL cannot use a sandbox host when ALLOW_TEST_KEYS is off"
  );
}

export const chariot = {
  api_key: process.env.CHARIOT_API_KEY,
  api_url: chariot_api_url,
  signing_key: process.env.CHARIOT_SIGNING_KEY,
} as const;

// optional. either unset (or blank) turns hosted-site calls off: the hosting
// client reports "hosting is off" and creates nothing
const hosting_url = process.env.HOSTING_URL?.trim() || undefined;
// the token rides on every call as a bearer, so plain http never carries it
if (hosting_url && URL.parse(hosting_url)?.protocol !== "https:") {
  throw new Error("HOSTING_URL is not an https url");
}

export const hosting = {
  url: hosting_url,
  token: process.env.HOSTING_TOKEN,
} as const;

export const coingecko = {
  api_key: process.env.COINGECKO_API_KEY,
} as const;

export const crypto_deposit_addr = {
  eth: process.env.CRYPTO_DEPOSIT_ADDR_ETH,
  evm: process.env.CRYPTO_DEPOSIT_ADDR_EVM,
  hbar: process.env.CRYPTO_DEPOSIT_ADDR_HBAR,
  reef: process.env.CRYPTO_DEPOSIT_ADDR_REEF,
} as const;

export const database = {
  url: process.env.DATABASE_URL,
  url_unpooled: process.env.DATABASE_URL_UNPOOLED,
} as const;

export const slack = {
  bot_token: process.env.SLACK_BOT_TOKEN,
  optional: process.env.SLACK_OPTIONAL === "on",
} as const;

export const email = {
  sender_name: required(
    "EMAIL_SENDER_NAME",
    process.env.EMAIL_SENDER_NAME?.trim()
  ),
  optional: process.env.EMAIL_OPTIONAL === "on",
} as const;

export const finnhub = {
  api_key: process.env.FINNHUB_API_KEY,
} as const;

export const google = {
  client_id: process.env.GOOGLE_CLIENT_ID,
  client_secret: process.env.GOOGLE_CLIENT_SECRET,
} as const;

export const hubspot = {
  access_token: process.env.HUBSPOT_ACCESS_TOKEN,
  forms_api: process.env.HUBSPOT_FORMS_API,
  optional: process.env.HUBSPOT_OPTIONAL === "on",
  portal_id: process.env.HUBSPOT_PORTAL_ID,
  subs_form_id: process.env.HUBSPOT_SUBS_FORM_ID,
  owner_id: process.env.HUBSPOT_OWNER_ID,
  deal_stage_id: process.env.HUBSPOT_DEAL_STAGE_ID,
} as const;

const np_api_url = required(
  "NOWPAYMENTS_API_URL",
  process.env.NOWPAYMENTS_API_URL
);
const np_simulate = process.env.NOWPAYMENTS_SIMULATE === "on";
if (
  !allow_test_keys &&
  URL.parse(np_api_url.trim())?.hostname.includes("sandbox")
) {
  throw new Error(
    "NOWPAYMENTS_API_URL cannot use a sandbox host when ALLOW_TEST_KEYS is off"
  );
}
if (!allow_test_keys && np_simulate) {
  throw new Error(
    "NOWPAYMENTS_SIMULATE cannot be on when ALLOW_TEST_KEYS is off"
  );
}

export const nowpayments = {
  api_key: process.env.NOWPAYMENTS_API_KEY,
  api_url: np_api_url,
  simulate: np_simulate,
  // trimmed: a pasted trailing newline fails every signature, silently
  ipn_secret: required(
    "NOWPAYMENTS_IPN_SECRET",
    process.env.NOWPAYMENTS_IPN_SECRET?.trim()
  ),
} as const;

// whether grants net what an npo owes. exactly "on": an optional key's usual `!!`
// would read "off" as on
export const owed_deductions = process.env.OWED_DEDUCTIONS === "on";

export const openexchange = {
  app_id: process.env.OPENEXCHANGE_APP_ID,
} as const;

const paypal_api_url = required("PAYPAL_API_URL", process.env.PAYPAL_API_URL);
if (
  !allow_test_keys &&
  URL.parse(paypal_api_url.trim())?.hostname.includes("sandbox")
) {
  throw new Error(
    "PAYPAL_API_URL cannot use a sandbox host when ALLOW_TEST_KEYS is off"
  );
}

const raw_paypal_web_url = required(
  "PAYPAL_WEB_URL",
  process.env.PAYPAL_WEB_URL?.trim()
).replace(/\/+$/, "");
const parsed_paypal_web_url = URL.parse(raw_paypal_web_url);
if (!parsed_paypal_web_url || parsed_paypal_web_url.protocol !== "https:") {
  throw new Error("PAYPAL_WEB_URL must be an https URL");
}
if (!allow_test_keys && parsed_paypal_web_url.hostname.includes("sandbox")) {
  throw new Error(
    "PAYPAL_WEB_URL cannot use a sandbox host when ALLOW_TEST_KEYS is off"
  );
}

const raw_paypal_sdk_env = required(
  "PAYPAL_SDK_ENV",
  process.env.PAYPAL_SDK_ENV?.trim()
);
if (raw_paypal_sdk_env !== "sandbox" && raw_paypal_sdk_env !== "production") {
  throw new Error('PAYPAL_SDK_ENV must be "sandbox" or "production"');
}
if (!allow_test_keys && raw_paypal_sdk_env === "sandbox") {
  throw new Error(
    'PAYPAL_SDK_ENV cannot be "sandbox" when ALLOW_TEST_KEYS is off'
  );
}

export const paypal = {
  api_url: paypal_api_url,
  web_url: raw_paypal_web_url,
  sdk_env: raw_paypal_sdk_env,
  client_id: process.env.PAYPAL_CLIENT_ID,
  client_secret: process.env.PAYPAL_CLIENT_SECRET,
  product_id: process.env.PAYPAL_PRODUCT_ID,
  webhook_id: process.env.PAYPAL_WEBHOOK_ID,
  plans: {
    weekly: process.env.PAYPAL_PLANS_WEEKLY,
    monthly: process.env.PAYPAL_PLANS_MONTHLY,
    annual: process.env.PAYPAL_PLANS_ANNUAL,
  },
} as const;

export const sentry = {
  dsn: process.env.SENTRY_DSN?.trim() || undefined,
} as const;

/** the running build's release: RELEASE where the worker declares it as a
 * text variable, else the Workers Builds commit sha. read per call, not at
 * import */
export const release = (): string | undefined =>
  process.env.RELEASE?.trim() ||
  process.env.WORKERS_CI_COMMIT_SHA?.trim() ||
  undefined;

export const smtp = {
  password: process.env.SMTP_PASSWORD,
} as const;

const stripe_secret_key = process.env.STRIPE_SECRET_KEY;
if (!allow_test_keys && stripe_secret_key?.startsWith("sk_test_")) {
  throw new Error(
    "STRIPE_SECRET_KEY cannot use a test key when ALLOW_TEST_KEYS is off"
  );
}

export const stripe = {
  secret_key: stripe_secret_key,
  webhook_secret: process.env.STRIPE_WEBHOOK_SECRET,
  subs_product_id: process.env.STRIPE_SUBS_PRODUCT_ID,
  // optional: an environment without connect still boots
  connect_client_id: process.env.STRIPE_CONNECT_CLIENT_ID,
  connect_webhook_secret: process.env.STRIPE_CONNECT_WEBHOOK_SECRET,
  // whether card donations route to a ready connected account. exactly "on",
  // as with owed_deductions
  connect_routing: process.env.STRIPE_CONNECT_ROUTING === "on",
} as const;

const turnstile_site_key = required(
  "TURNSTILE_SITE_KEY",
  process.env.TURNSTILE_SITE_KEY?.trim()
);
const turnstile_secret_key =
  process.env.TURNSTILE_SECRET_KEY?.trim() || undefined;
if (
  !allow_test_keys &&
  (is_dummy_turnstile_key(turnstile_site_key) ||
    (turnstile_secret_key && is_dummy_turnstile_key(turnstile_secret_key)))
) {
  throw new Error(
    "Cloudflare Turnstile test keys are not allowed when ALLOW_TEST_KEYS is off"
  );
}

export const turnstile = {
  site_key: turnstile_site_key,
  // read at verification time so a missing secret fails closed on protected
  // actions without taking down unrelated webhooks or scheduled jobs
  secret_key: turnstile_secret_key,
} as const;

const wise_api_url = process.env.WISE_API_URL;
if (
  !allow_test_keys &&
  wise_api_url &&
  URL.parse(wise_api_url.trim())?.hostname.includes("sandbox")
) {
  throw new Error(
    "WISE_API_URL cannot use a sandbox host when ALLOW_TEST_KEYS is off"
  );
}

export const wise = {
  api_token: process.env.WISE_API_TOKEN,
  api_url: wise_api_url,
  profile_id: process.env.WISE_PROFILE_ID,
  balance_id_usd: process.env.WISE_BALANCE_ID_USD,
} as const;

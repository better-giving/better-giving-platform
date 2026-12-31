import type { TAlchemyChainId } from "./alchemy-webhook/types";
import { required } from "./env-required";

// opaque deployment tag used only for alert sender labels and error-tracker
// environment tags — never branch behavior on it.
export const stage = process.env.STAGE;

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

// what is `required` here is required of both workers, on every server boot;
// `check_env` only guards build and dev. one only the site requires goes in
// ./env-site.
export const app = {
  slug: process.env.APP_SLUG,
  npo_id: process.env.APP_NPO_ID,
  api_encryption_key: required(
    "APP_API_ENCRYPTION_KEY",
    process.env.APP_API_ENCRYPTION_KEY
  ),
  // optional shared credential for agent donate calls. when a request presents
  // it, the hourly cap is per token; otherwise it is per trusted client address.
  agent_donation_token: process.env.AGENT_DONATION_TOKEN,
  // optional. absent (or blank) leaves the agent IRS fallback off. never call
  // the Nonprofits API without it — a missing key is not an anonymous client.
  nonprofits_api_key: process.env.NONPROFITS_API_KEY,
  // whether the cookie consent banner and third-party tracking scripts load
  cookie_consent: process.env.COOKIE_CONSENT === "on",
  // whether Better Auth's built-in /api/auth/* rate limiter runs (on by default)
  auth_rate_limit: process.env.AUTH_RATE_LIMIT !== "off",
} as const;

export const ai_gateway = {
  id: process.env.AI_GATEWAY_ID?.trim() || undefined,
} as const;

/** optional: without it a manual wire's bank statement isn't read, and the
 * applicant types its details */
export const anthropic = {
  api_key: process.env.ANTHROPIC_API_KEY?.trim() || undefined,
} as const;

export const anvil = {
  api_key: process.env.ANVIL_API_KEY,
  /** fiscal sponsorship template for international (`other`) applicants.
   * `fsa_template_eid` never picks it for the u.s. sponsorship types */
  fsa_template_id: process.env.ANVIL_FSA_TEMPLATE_ID,
  /** optional template for U.S. fiscal sponsorship after staff release */
  fsa_2026_template_id:
    process.env.ANVIL_FSA_2026_TEMPLATE_ID?.trim() || undefined,
  org_slug: process.env.ANVIL_ORG_SLUG,
  test_mode: process.env.ANVIL_TEST_MODE === "on",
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

export const chariot = {
  api_key: process.env.CHARIOT_API_KEY,
  api_url: process.env.CHARIOT_API_URL,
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
  skip_reserved: process.env.EMAIL_SKIP_RESERVED === "on",
} as const;

/** a setting that lists addresses, split by commas */
const addresses = (name: string, value: string | undefined): string[] => {
  const list = (value ?? "")
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
  if (list.length === 0) throw new Error(`${name} is not set`);
  return list;
};

// who mail to staff goes to
export const staff_mail = {
  /** contributions, investment trades, and transfers a donor says are coming */
  activity: addresses(
    "STAFF_ACTIVITY_EMAILS",
    process.env.STAFF_ACTIVITY_EMAILS
  ),
  /** the grants run's schedule */
  grants: addresses("STAFF_GRANTS_EMAILS", process.env.STAFF_GRANTS_EMAILS),
  /** employer match claims filed or refunded, a copy of a nonprofit's gift
   * notice and of every owed notice, and the receipt and match mails of a gift
   * whose donor's address never came */
  inbox: addresses("STAFF_INBOX_EMAILS", process.env.STAFF_INBOX_EMAILS),
  subject_prefix: process.env.STAFF_SUBJECT_PREFIX?.trim() || undefined,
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

export const nowpayments = {
  api_key: process.env.NOWPAYMENTS_API_KEY,
  api_url: required("NOWPAYMENTS_API_URL", process.env.NOWPAYMENTS_API_URL),
  simulate: process.env.NOWPAYMENTS_SIMULATE === "on",
} as const;

// whether grants net what an npo owes. exactly "on": an optional key's usual `!!`
// would read "off" as on
export const owed_deductions = process.env.OWED_DEDUCTIONS === "on";

export const openexchange = {
  app_id: process.env.OPENEXCHANGE_APP_ID,
} as const;

const raw_paypal_web_url = required(
  "PAYPAL_WEB_URL",
  process.env.PAYPAL_WEB_URL?.trim()
).replace(/\/+$/, "");
const parsed_paypal_web_url = URL.parse(raw_paypal_web_url);
if (!parsed_paypal_web_url || parsed_paypal_web_url.protocol !== "https:") {
  throw new Error("PAYPAL_WEB_URL must be an https URL");
}

const raw_paypal_sdk_env = required(
  "PAYPAL_SDK_ENV",
  process.env.PAYPAL_SDK_ENV?.trim()
);
if (raw_paypal_sdk_env !== "sandbox" && raw_paypal_sdk_env !== "production") {
  throw new Error('PAYPAL_SDK_ENV must be "sandbox" or "production"');
}

export const paypal = {
  api_url: required("PAYPAL_API_URL", process.env.PAYPAL_API_URL),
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

export const stripe = {
  secret_key: process.env.STRIPE_SECRET_KEY,
  webhook_secret: process.env.STRIPE_WEBHOOK_SECRET,
  subs_product_id: process.env.STRIPE_SUBS_PRODUCT_ID,
  // optional: an environment without connect still boots
  connect_client_id: process.env.STRIPE_CONNECT_CLIENT_ID,
  connect_webhook_secret: process.env.STRIPE_CONNECT_WEBHOOK_SECRET,
} as const;

export const turnstile = {
  site_key: required(
    "TURNSTILE_SITE_KEY",
    process.env.TURNSTILE_SITE_KEY?.trim()
  ),
  // read at verification time so a missing secret fails closed on protected
  // actions without taking down unrelated webhooks or scheduled jobs
  secret_key: process.env.TURNSTILE_SECRET_KEY?.trim() || undefined,
} as const;

export const wise = {
  api_token: process.env.WISE_API_TOKEN,
  api_url: process.env.WISE_API_URL,
  profile_id: process.env.WISE_PROFILE_ID,
  balance_id_usd: process.env.WISE_BALANCE_ID_USD,
} as const;

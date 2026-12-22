// read by `cf` and @cloudflare/vite-plugin when the build runs.
//
// the server reads its configuration from process.env, which workerd fills
// from text bindings and secrets under nodejs_compat
// (nodejs_compat_populate_process_env, on from compatibility date
// 2025-04-01). the key list is lib/env.ts's SERVER_KEYS plus the optional keys
// .server/env.ts reads; the VITE_* keys and the build-only ones
// (ASSET_BASE_URL, ASSETS_S3_*, SENTRY_AUTH_TOKEN, SENTRY_PROJECT) are read by
// the build from the shell and `.env*` files, never by the worker.
// DATABASE_URL_UNPOOLED is migrate's alone, and migrations do not run from the
// worker; staging's and test's workers hold it as a secret.
//
// every text var and secret each worker holds is declared below, per stage:
// `cf deploy` replaces the worker's text variables with exactly these, so a
// var set only in the dashboard is gone on the next deploy. none of the values
// are secrets. a secret is declared by name; its value is set outside the
// config, with `cf workers secrets update <NAME> --worker <worker>`. declare
// one on a stage only when that stage's worker holds it. lib/env.ts
// OPTIONAL_KEYS describes the defaults for missing settings. No stage
// sets STRIPE_CONNECT_ROUTING, CONNECTOR_ORIGINS or AGENT_DONATION_TOKEN;
// ANVIL_FSA_2026_TEMPLATE_ID is an optional text variable for new agreements.
// hosting uses the HOSTING_CONTROL Service Binding instead of HOSTING_URL /
// HOSTING_TOKEN.
import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./workers/app.ts" with { type: "cf-worker" };

// kept as literals instead of importing workers/cron-plan.ts:
// @cloudflare/vite-plugin adds every config dependency to Vite's
// server.fs.deny, blocking shared app/SSR imports in local dev.
const CRON_SCHEDULES = [
  "30 2 * * *",
  "*/15 * * * *",
  "0 0 */3 * *",
  "0 0 1 * *",
  "0 */6 * * *",
  "0 6 * * *",
  "0 0 * * *",
  "0 3 * * *",
] as const;
const PARTNER_CRON = "1,11,21,31,41,51 * * * *";

// the secrets every stage holds: names only.
const SECRETS = [
  "APP_API_ENCRYPTION_KEY",
  "APP_SESSION_SECRET",
  "APP_COOKIE_SECRET",
  "DATABASE_URL",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "PAYPAL_CLIENT_SECRET",
  "WISE_API_TOKEN",
  "ANVIL_API_KEY",
  "ANVIL_WEBHOOK_TOKEN",
  "CHARIOT_API_KEY",
  "CHARIOT_SIGNING_KEY",
  "NOWPAYMENTS_API_KEY",
  "NOWPAYMENTS_IPN_SECRET",
  "GOOGLE_CLIENT_SECRET",
  "BETTER_AUTH_API_KEY",
  "COINGECKO_API_KEY",
  "FINNHUB_API_KEY",
  "OPENEXCHANGE_APP_ID",
  // workers/rate-limit.ts: a request carrying it in `x-dash-bypass` skips the
  // /api/auth limit. lib/env.ts OPTIONAL_KEYS: the app runs without it, but a
  // deploy that declares a secret expects the worker to hold it, so set it on
  // every stage's worker before this config deploys
  "DASH_BYPASS_KEY",
  // .server/turnstile.ts: verifies public-form Turnstile tokens via siteverify.
  // a deploy that declares a secret expects the worker to hold it, so bind it
  // on every stage's worker (`cf workers secrets update TURNSTILE_SECRET_KEY`)
  // first
  "TURNSTILE_SECRET_KEY",
] as const;

// what a stage's worker holds beyond the shared list. the test stage holds
// staging's names, each with its own value
const STAGING_SECRETS = ["DATABASE_URL_UNPOOLED"] as const;
const PRODUCTION_SECRETS = [
  "ALCHEMY_SIGNING_KEY_BNB_MAINNET",
  "ALCHEMY_SIGNING_KEY_ETH_MAINNET",
  "HUBSPOT_ACCESS_TOKEN",
  "NONPROFITS_API_KEY",
  "SLACK_BOT_TOKEN",
  "SMTP_PASSWORD",
  "STRIPE_CONNECT_CLIENT_ID",
  "STRIPE_CONNECT_WEBHOOK_SECRET",
] as const;

// the same on every stage
const SHARED_VARS = {
  APP_NPO_ID: "1",
  APP_SLUG: "better-giving",
  CRYPTO_DEPOSIT_ADDR_ETH: "0xa6eD216F5468f3dD7a42c49Cf08Af22AC5085ce7",
  CRYPTO_DEPOSIT_ADDR_EVM: "0xa6ed216f5468f3dd7a42c49cf08af22ac5085ce7",
  CRYPTO_DEPOSIT_ADDR_HBAR: "0.0.8350838-uczsr",
  CRYPTO_DEPOSIT_ADDR_REEF: "5Fqc8bDdteB52AHW2nbkav5iKTZ6G7PmC7CMFvti2si7YVqb",
  HUBSPOT_DEAL_STAGE_ID: "6949062",
  HUBSPOT_FORMS_API: "https://api.hsforms.com",
  HUBSPOT_OWNER_ID: "116450770",
  HUBSPOT_PORTAL_ID: "24900163",
  HUBSPOT_SUBS_FORM_ID: "6593339e-cc5d-4375-bd06-560a8c88879c",
  // public site key for the shared better-giving-platform managed widget
  TURNSTILE_SITE_KEY: "0x4AAAAAAGmL8kyiJ5jSFbFz",
};

// each plan id is a paypal subscription plan, one per currency and interval,
// as a json text var
const STAGING_PLANS = {
  WEEKLY: {
    USD: "P-4TN63139W8756590VNHYI5NY",
    AUD: "P-3BW53499YP2524627NHYI5NY",
    CAD: "P-09K23888WA1100848NHYI5OA",
    EUR: "P-6FX48182PR243060SNHYI5OI",
    GBP: "P-4CA99767XX349334XNHYI5OQ",
    CHF: "P-54J245563R082773CNHYI5OQ",
    CZK: "P-7F3040570C4811941NHYI5OY",
    DKK: "P-8B0224592M601542MNHYI5PA",
    HKD: "P-0UH92651V1112574LNHYI5PI",
    ILS: "P-6J8105450U5678729NHYI5PQ",
    MXN: "P-4V61251894391823KNHYI5PQ",
    NZD: "P-02W13473RK3119155NHYI5QA",
    NOK: "P-46L49643ML283293PNHYI5QI",
    PHP: "P-0PL19952DD8295542NHYI5QQ",
    PLN: "P-9LW98440JV080810PNHYI5QY",
    RUB: "P-3VK781997Y220570KNHYI5RA",
    SGD: "P-6AT650221P467790HNHYI5RI",
    SEK: "P-1NY53683NF714862GNHYI5RI",
    THB: "P-05C394704T6959713NHYI5RY",
    BRL: "P-88R81261K4527781HNHYI5SA",
    JPY: "P-39R87895A4782932KNHYI5SQ",
    HUF: "P-3L833513X02472313NHYI5SY",
    TWD: "P-6P551705XV742572CNHYI5TA",
  },
  MONTHLY: {
    USD: "P-5WW51624855119041NHYI5HY",
    AUD: "P-2Y623829F09073843NHYI5II",
    CAD: "P-69S156002J4088445NHYI5IQ",
    EUR: "P-0TK731917U488364YNHYI5IY",
    GBP: "P-38642581C34311001NHYI5JA",
    CHF: "P-9FT23098K0987035YNHYI5JI",
    CZK: "P-5WM7053385602643SNHYI5JQ",
    DKK: "P-3UA89850K3296601HNHYI5JY",
    HKD: "P-5PX30458XU840325ANHYI5KA",
    ILS: "P-3JE62064DA099974DNHYI5KA",
    MXN: "P-1BH36406KX079762YNHYI5KI",
    NZD: "P-07W33967SJ104440TNHYI5KQ",
    NOK: "P-88L66766HM814974TNHYI5KY",
    PHP: "P-73G81455FR948543WNHYI5LA",
    PLN: "P-0JS09030BX851701ENHYI5LQ",
    RUB: "P-1U611619TT7599420NHYI5LQ",
    SGD: "P-00H06403DK391893YNHYI5MA",
    SEK: "P-75K8592965153291LNHYI5MI",
    THB: "P-5TV071517C664461CNHYI5MQ",
    BRL: "P-9BM925184J932003LNHYI5MY",
    JPY: "P-22V666573R8537711NHYI5MY",
    HUF: "P-5TC3634162802200VNHYI5NA",
    TWD: "P-8Y246386GG737160BNHYI5NQ",
  },
  ANNUAL: {
    USD: "P-4AW76876XD750220BNHYI5TI",
    AUD: "P-2BH3888489682812MNHYI5TY",
    CAD: "P-6XL87004AE425013UNHYI5TY",
    EUR: "P-4D30247266166781HNHYI5UI",
    GBP: "P-3E309008H3247640JNHYI5UQ",
    CHF: "P-8E672183XN0851634NHYI5VA",
    CZK: "P-1B013488JR206543MNHYI5VI",
    DKK: "P-7VD00434WF797770HNHYI5VQ",
    HKD: "P-6MN902548F996025MNHYI5VY",
    ILS: "P-90F82799YK6512209NHYI5WA",
    MXN: "P-3XY842808A6233452NHYI5WI",
    NZD: "P-08D51490DC797344HNHYI5WY",
    NOK: "P-4U920756FG3188717NHYI5XA",
    PHP: "P-913946749W754793SNHYI5XI",
    PLN: "P-9F297171WH343533JNHYI5XQ",
    RUB: "P-95R07550X4544604RNHYI5XY",
    SGD: "P-14R33411FA9510236NHYI5YA",
    SEK: "P-2F210459GC138863LNHYI5YI",
    THB: "P-5BV5344805968501HNHYI5YQ",
    BRL: "P-2D336403AD840245YNHYI5YY",
    JPY: "P-7UN82771P7557680SNHYI5ZA",
    HUF: "P-02137464TL094592LNHYI5ZI",
    TWD: "P-8C189104FB2628806NHYI5ZI",
  },
};

const PRODUCTION_PLANS = {
  WEEKLY: {
    USD: "P-8NS61127CL046560JNE4UESI",
    AUD: "P-4AF02744R71152610NE4UESI",
    CAD: "P-1UJ24842GK893080RNE4UESI",
    EUR: "P-6E617176A45728820NE4UESQ",
    GBP: "P-1T2199073W765810SNE4UESQ",
    CHF: "P-2YS325213C686045ANE4UESQ",
    CZK: "P-1V078710414791934NE4UESY",
    DKK: "P-9GD04252T7688524SNE4UETA",
    HKD: "P-6B780710EY650314NNE4UETA",
    ILS: "P-7AJ8017539646743KNE4UETA",
    MXN: "P-0WT16727N80532317NE4UETA",
    NZD: "P-5PA503117W498774XNE4UETI",
    NOK: "P-1KG20739DG9438412NE4UETI",
    PHP: "P-7S697974XJ687270XNE4UETI",
    PLN: "P-7ML82100RV094840KNE4UETQ",
    RUB: "P-20L19801DG0068708NE4UETQ",
    SGD: "P-3NP40285UL782604KNE4UETQ",
    SEK: "P-7UB90849XJ121163SNE4UETY",
    THB: "P-4VK265353F2682839NE4UETY",
    JPY: "P-9AP89455PD728342ENE4UEUA",
    HUF: "P-54E599778A379451GNE4UEUA",
    TWD: "P-7LU05231MU837550HNE4UEUA",
    BRL: "P-86K42379NB411694ENE4UEUI",
  },
  MONTHLY: {
    USD: "P-1Y8851587P951430FNE32VGQ",
    AUD: "P-22Y345318Y314153DNE32VGY",
    CAD: "P-32E99701CV961542VNE32VGY",
    EUR: "P-90F32271PL646101FNE32VHA",
    GBP: "P-9UY73439V5830871XNE32VHA",
    CHF: "P-9BV14550BR3776513NE32VHA",
    CZK: "P-9NE46660PS6371745NE32VHI",
    DKK: "P-12W39229N2940982WNE32VHI",
    HKD: "P-06T914069N043871VNE32VHI",
    ILS: "P-669031476C6948136NE32VHQ",
    MXN: "P-0R1268554K1473839NE32VHQ",
    NZD: "P-77986005SC796860PNE32VHQ",
    NOK: "P-24L75469CL077511YNE32VHY",
    PHP: "P-6VT52116CF782053VNE32VHY",
    PLN: "P-6SK75643835781646NE32VHY",
    RUB: "P-57Y66343SM1902020NE32VIA",
    SGD: "P-9UY229647B030283KNE32VIA",
    SEK: "P-5JG20402GE1247127NE32VII",
    THB: "P-0WE17022VV9436801NE32VII",
    JPY: "P-2H411463HJ218263DNE32VII",
    HUF: "P-5TH94206C0367841UNE32VIQ",
    TWD: "P-53367730CS196233DNE32VIQ",
    BRL: "P-9DJ311317C7282629NE32VIY",
  },
  ANNUAL: {
    USD: "P-28K02322C6904544KNFSRMHY",
    AUD: "P-0Y786312GC203151WNFSRMHY",
    CAD: "P-3XN79584L9602735WNFSRMIA",
    EUR: "P-1N3673404T7442610NFSRMIA",
    GBP: "P-5V7218601N130852BNFSRMIA",
    CHF: "P-2GF13419JD8397244NFSRMIA",
    CZK: "P-6L104640GH250225NNFSRMII",
    DKK: "P-85S87422HT768152XNFSRMII",
    HKD: "P-2X599189DV707393SNFSRMIQ",
    ILS: "P-6VD089588C704151LNFSRMIQ",
    MXN: "P-7A111456WB244643ANFSRMIQ",
    NZD: "P-5BL47010G5333900DNFSRMIY",
    NOK: "P-4N4401829V3994940NFSRMIY",
    PHP: "P-5BK852251F725194MNFSRMJA",
    PLN: "P-5DB74056317506125NFSRMJA",
    RUB: "P-34H31469W0042242PNFSRMJA",
    SGD: "P-4CM5643504495090MNFSRMJI",
    SEK: "P-4BR0782266270621BNFSRMJI",
    THB: "P-4GH75315862966400NFSRMJI",
    JPY: "P-7MJ57974JN827541YNFSRMJQ",
    HUF: "P-17712914SB154440SNFSRMJQ",
    TWD: "P-33636077UD097781RNFSRMJQ",
    BRL: "P-7H102412SL941144VNFSRMJY",
  },
};

const plans = (p: typeof STAGING_PLANS) => ({
  PAYPAL_PLANS_WEEKLY: JSON.stringify(p.WEEKLY),
  PAYPAL_PLANS_MONTHLY: JSON.stringify(p.MONTHLY),
  PAYPAL_PLANS_ANNUAL: JSON.stringify(p.ANNUAL),
});

const STAGING_VARS = {
  ...SHARED_VARS,
  ...plans(STAGING_PLANS),
  STAGE: "staging",

  AI_GATEWAY_ID: "bg-platform-staging",
  ANVIL_FSA_TEMPLATE_ID: "p4zqMt8s35dvsVkitVr4",
  ANVIL_ORG_SLUG: "better-giving",
  ANVIL_TEST_MODE: "on",
  BASE_URL: "https://better-giving.dev",
  CHARIOT_API_URL: "https://sandboxapi.givechariot.com",
  CONNECTOR_RETURN_URL: "https://app.connect.better.giving/connect/return",
  EMAIL_OPTIONAL: "on",
  EMAIL_SENDER_NAME: "Better Giving 🧪",
  GOOGLE_CLIENT_ID:
    "963505153395-9rh7vlbol867fu1picvn6cn7ol5akspv.apps.googleusercontent.com",
  HOSTED_SITE_ORIGIN_OVERRIDES: "demo=https://bg-standalone-demo.fly.dev",
  HUBSPOT_OPTIONAL: "on",
  NOWPAYMENTS_API_URL: "https://api-sandbox.nowpayments.io/v1",
  NOWPAYMENTS_SIMULATE: "on",
  PAYPAL_API_URL: "https://api-m.sandbox.paypal.com",
  PAYPAL_SDK_ENV: "sandbox",
  PAYPAL_WEB_URL: "https://www.sandbox.paypal.com",
  PAYPAL_CLIENT_ID:
    "AZb9ieHtIxeQj6itSB34o51Ek23wcg6h27Zmk378ECnIpyoREXn8wK3rEODuxySBcHntAwhnaqOOsVg5",
  PAYPAL_PRODUCT_ID: "PROD-42J36310AP627180G",
  PAYPAL_WEBHOOK_ID: "94W26743WM454803T",
  SITE_DOMAIN: "better-giving.dev",
  SLACK_OPTIONAL: "on",
  STRIPE_SUBS_PRODUCT_ID: "prod_UkfMlhVhKp1OfO",
  UPLOADS_PUBLIC_URL: "https://cdn.staging.better.giving",
  WISE_API_URL: "https://api.wise-sandbox.com",
  WISE_BALANCE_ID_USD: "345855",
  WISE_PROFILE_ID: "29814520",
};

// test.better.giving: where a change headed to `main` is checked before it
// merges. it takes staging's sandbox services with its own address, storage
// and database, declares no origin override and binds no hosting worker
const { HOSTED_SITE_ORIGIN_OVERRIDES: _, ...SANDBOX_VARS } = STAGING_VARS;
const TEST_VARS = {
  ...SANDBOX_VARS,
  STAGE: "test",
  AI_GATEWAY_ID: "bg-platform-test",
  // a test-only stand-in: the 2024 wording in the 2026 field layout, marked
  // "TEST STAND-IN" on the page
  ANVIL_FSA_2026_TEMPLATE_ID: "3mSQtymFZjhPwQDF5dd0",
  BASE_URL: "https://test.better.giving",
  SITE_DOMAIN: "test.better.giving",
  // Cloudflare's always-pass test key: it passes only with the matching test
  // secret, TURNSTILE_TEST_SECRET_PASS in lib/turnstile.ts
  // (developers.cloudflare.com/turnstile/troubleshooting/testing/)
  TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  UPLOADS_PUBLIC_URL: "https://pub-4e6bd7d052cf435481240dbdb2446a89.r2.dev",
};

// production carries no sandbox host: a production deploy that fell back to
// one would take real money against a sandbox. OWED_DEDUCTIONS is on here only
const PRODUCTION_VARS = {
  ...SHARED_VARS,
  ...plans(PRODUCTION_PLANS),
  STAGE: "production",
  AI_GATEWAY_ID: "better-giving-platform",
  ANVIL_FSA_TEMPLATE_ID: "zy0JTn2i5BDrGldfef7H",
  ANVIL_ORG_SLUG: "angel-protocol",
  BASE_URL: "https://better.giving",
  CHARIOT_API_URL: "https://api.givechariot.com",
  CONNECTOR_RETURN_URL: "https://app.connect.better.giving/connect/return",
  COOKIE_CONSENT: "on",
  EMAIL_SENDER_NAME: "Better Giving 😇",
  GOOGLE_CLIENT_ID:
    "963505153395-nt6adrhdbenk9l05ir1btbg4hil53mp4.apps.googleusercontent.com",
  NOWPAYMENTS_API_URL: "https://api.nowpayments.io/v1",
  OWED_DEDUCTIONS: "on",
  PAYPAL_API_URL: "https://api-m.paypal.com",
  PAYPAL_SDK_ENV: "production",
  PAYPAL_WEB_URL: "https://www.paypal.com",
  PAYPAL_CLIENT_ID:
    "AZqmhZ0gvsk9j-97OhOPMUWtA2hL1e0JK7UfOvfXYYs5ZxbD1Hzs52_Laq9ZXG1jov4wyBoX2198aUK_",
  PAYPAL_PRODUCT_ID: "PROD-9UC45044WN0618257",
  PAYPAL_WEBHOOK_ID: "30545633DX4877836",
  // check_env enforces this list when serving locally with these settings.
  // The deployed Worker gets the same three secrets from PRODUCTION_SECRETS.
  REQUIRED_KEYS: "SLACK_BOT_TOKEN,SMTP_PASSWORD,HUBSPOT_ACCESS_TOKEN",
  SENTRY_DSN:
    "https://ead2ababab4f46419de70f8fbe9911c0@bugsink-justin.fly.dev/1",
  SITE_DOMAIN: "better.giving",
  STRIPE_SUBS_PRODUCT_ID: "prod_PW6kMSVO5VIITC",
  UPLOADS_PUBLIC_URL: "https://cdn.better.giving",
  WISE_API_URL: "https://api.wise.com",
  WISE_BALANCE_ID_USD: "69725376",
  WISE_PROFILE_ID: "45012460",
};

// the first 8 characters of the commit the build runs on: Workers Builds sets
// WORKERS_CI_COMMIT_SHA (developers.cloudflare.com/workers/ci-cd/builds/configuration/).
// connector hello and the error reporter read it as RELEASE. a build outside
// Workers Builds (a hand-run deploy) has no sha, so RELEASE is left undeclared:
// a "dev" string would beat the reporter's own fallbacks and group every event
// under it, while an unset RELEASE is what hello already reports as "dev".
const RELEASE = (process.env.WORKERS_CI_COMMIT_SHA ?? "").trim().slice(0, 8);

// the environment is picked when the app is built, not when it is deployed:
// `CLOUDFLARE_ENV=production cf build` picks the production stage and
// `CLOUDFLARE_ENV=test` the test stage; unset, or anything else, picks staging,
// so a bare build and deploy can only ever be staging. vite's own mode can't
// pick it: a bare build is mode "production" too, and the mode also selects
// which `.env.<mode>` file the build reads (utils/check-env.ts). cf does not
// merge stages, so each stage entry is complete.
const STAGES = {
  staging: {
    worker_name: "bg-platform-staging",
    rate_limit_prefix: 28300,
    queue: "bg-platform-staging-queue",
    queue_dlq: "bg-platform-staging-dlq",
    crons: [...CRON_SCHEDULES, PARTNER_CRON],
    uploads_bucket: "bg-platform-blob-public-staging",
    docs_bucket: "bg-platform-blob-private-staging",
    // account-level Hyperdrive config on neon's direct host (not the pooler),
    // with query caching off. ids are references, not secrets.
    hyperdrive_id: "2cf3ba18b52e4d5c8aeda999b63ffbac",
    hosting_platform: "hosting-platform-staging",
    hosting_dispatcher: "hosting-dispatcher-staging",
    custom_domain_only: false,
    secrets: [...SECRETS, ...STAGING_SECRETS],
    vars: STAGING_VARS,
  },
  test: {
    worker_name: "bg-platform-test",
    rate_limit_prefix: 28320,
    queue: "bg-platform-test-queue",
    queue_dlq: "bg-platform-test-dlq",
    // no schedule: a cron run every few minutes keeps the test database awake
    crons: [],
    uploads_bucket: "bg-platform-blob-public-test",
    docs_bucket: "bg-platform-blob-private-test",
    hyperdrive_id: "86438f0fa90d4cca9bc77fa1b13e8f68",
    hosting_platform: null,
    hosting_dispatcher: null,
    // `cf deploy` turns the workers.dev and preview addresses on when the
    // config leaves them out
    custom_domain_only: true,
    secrets: [...SECRETS, ...STAGING_SECRETS],
    vars: TEST_VARS,
  },
  production: {
    worker_name: "better-giving-platform",
    rate_limit_prefix: 28310,
    queue: "better-giving-platform-queue",
    queue_dlq: "better-giving-platform-dlq",
    crons: [...CRON_SCHEDULES],
    uploads_bucket: "bg-platform-blob-public",
    docs_bucket: "bg-platform-blob-private",
    hyperdrive_id: "c016e85fa44e49d1bffac9e77c05e3c5",
    hosting_platform: "hosting-platform",
    hosting_dispatcher: "hosting-dispatcher",
    custom_domain_only: false,
    secrets: [...SECRETS, ...PRODUCTION_SECRETS],
    vars: PRODUCTION_VARS,
  },
} as const;

const picked = process.env.CLOUDFLARE_ENV;
const stage =
  picked === "production" || picked === "test"
    ? STAGES[picked]
    : STAGES.staging;

// the rate limit bindings workers/rate-limit.ts reads: one per {limit, period}
// pair its table uses, named RATE_LIMIT_<limit>_<period>, and keyed in code by
// rule and ip. a namespace id is unique to the account and counts only under
// that id, so each stage holds different ids and none share a count.
const RATE_LIMIT_PAIRS = [
  { limit: 3, period: 60 },
  { limit: 5, period: 60 },
  { limit: 10, period: 60 },
  { limit: 20, period: 60 },
] as const;
const rate_limit_bindings = Object.fromEntries(
  RATE_LIMIT_PAIRS.map(({ limit, period }, i) => [
    `RATE_LIMIT_${limit}_${period}`,
    bindings.rateLimit({
      namespace: `${stage.rate_limit_prefix}${i + 1}`,
      simple: { limit, period },
    }),
  ])
);

const secret_bindings = Object.fromEntries(
  stage.secrets.map((name) => [name, bindings.secret()])
);
const text_bindings = Object.fromEntries(
  Object.entries({
    ...stage.vars,
    ...(RELEASE ? { RELEASE } : {}),
  }).map(([name, value]) => [name, bindings.text(value)])
);

// one shape for every stage, so only the id differs. `cf dev` runs the staging
// stage and does not start without a dev connection string for the binding: a
// developer exports CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
// (the dev database's direct url) in the shell, and `cf dev` reads it from
// there. the config never holds a dev url, so no build, however it is run, can
// write one into worker.config.json.
const hyperdrive_binding = (id: string) => bindings.hyperdrive({ id });

// a preview is uploaded under the real worker's name, which is the name Workers
// Builds expects: staging's name there is overridden with a warning. it keeps
// the bindings its stage resolves to, so a preview built under the staging
// stage still holds staging's.
export default defineConfig(({ isPreview }) => {
  // cf marks a preview build with isPreview. Workers Builds runs the preview's
  // build_command before cf previews deploy uploads that Build Output, and
  // that build has isPreview false, so the preview's non-secret CF_PREVIEW=1
  // build var marks it too.
  const preview_upload = isPreview || process.env.CF_PREVIEW === "1";
  return {
    worker: {
      name: preview_upload ? "better-giving-platform" : stage.worker_name,
      // the newest date the pinned workerd supports
      compatibilityDate: "2026-12-01",
      // fetch_redirect_error: `redirect: "error"` (connector, hosting client)
      // rejects without it until the 2026-12-22 default
      compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
      entrypoint,
      ...(stage.custom_domain_only && !preview_upload
        ? { workersDev: false, previewUrls: false }
        : {}),
      // logs and traces persist to Workers Observability next to bugsink, which
      // stays the error tracker. errors/report.ts logs one json object per
      // report, so its fields are indexed there. redactQueryString drops query
      // strings from logged and traced urls: finnhub (`?token=` in
      // .server/kit/finnhub.ts), openexchange (`?app_id=` in
      // src/routes/api.cron.currencies/handler.ts), magic-link
      // (src/.server/auth/login-link.ts, src/.server/auth/resume-link.ts),
      // password-reset (src/.server/auth/password-reset.ts) and photo-upload
      // (src/routes/photo-upload.tsx) urls carry keys or tokens in query
      // params; outgoing hosted photo uploads pass the site token in the
      // Authorization header (.server/connector/hosted-photo.ts). server source
      // maps need no field here: vite.config.ts sets the ssr environment's
      // build.sourcemap, and `cf deploy` scans the bundle folder, marks every
      // `.map` a `sourcemap` module (@cloudflare/build-output-utils
      // scanModules) and uploads them as `application/source-map` parts with
      // the Worker (cf@1.0.0, on unless the deploy is a temporary-account one).
      // the client's maps are deleted at build.
      observability: {
        enabled: true,
        redactQueryString: true,
        logs: { enabled: true },
        traces: { enabled: true },
      },
      // a preview carries none: crons and the consumer belong to the real
      // worker, and a preview upload rejects the field.
      ...(preview_upload
        ? {}
        : {
            triggers: [
              ...stage.crons.map((schedule) =>
                triggers.scheduled({ schedule })
              ),
              // batches of 10 are run one message at a time, in one db scope,
              // and one batch at a time. the nav ledger (splits, refused
              // transfers, the daily nav update) and the weekly country totals
              // read a shared row and write from it with no lock, so two at
              // once would lose one's units or amount: lock them all before
              // raising this, and keep a cap so a backlog cannot open 250 pools
              // on neon. a message that was never acked is retried after a
              // minute
              triggers.queue({
                name: stage.queue,
                deadLetterQueue: stage.queue_dlq,
                maxBatchSize: 10,
                maxBatchTimeout: 5,
                maxConcurrency: 1,
                maxRetries: 5,
                retryDelay: 60,
              }),
            ],
          }),
      // the paid plan's ceiling, 5 min of cpu (default 30 s). worker-wide, so it
      // also bounds a request; a cron's wall time is 15 min, over the jobs'
      // 800 s maxDuration (developers.cloudflare.com/workers/platform/limits/)
      limits: { cpuMs: 300000 },
      // the one host-wide limit, workers/rate-limit-window.ts. the worker
      // reaches it through `ctx.exports`, so it needs no binding; this entry is
      // its migration: a new sqlite-backed class
      exports: {
        RateLimitWindow: exports.durableObject({ storage: "sqlite" }),
      },
      env: {
        // Cloudflare Workers AI + AI Gateway binding (.server/cloudflare-ai.ts,
        // .server/clef.ts): routes Clef 2 layout decisions and spam checks
        // through the stage's AI_GATEWAY_ID with no gateway token secret.
        AI: bindings.ai(),
        // two buckets (.server/blob-store.ts), so a public domain can never
        // reach a document: UPLOADS_BUCKET holds the `u/` uploads and is the one
        // UPLOADS_PUBLIC_URL serves; DOCS_BUCKET holds the private documents,
        // gets no public domain or r2.dev url, and is read only through
        // /api/docs.
        UPLOADS_BUCKET: bindings.r2({ name: stage.uploads_bucket }),
        DOCS_BUCKET: bindings.r2({ name: stage.docs_bucket }),
        // mail (.server/email-transport.ts), sent through Cloudflare Email
        // Service. until the sending domain (the one in packages/brand EMAILS.hi)
        // is onboarded and verified there, every send fails with
        // E_SENDER_DOMAIN_NOT_* and is logged; when EMAIL_OPTIONAL=on it is
        // skipped, as a missing SMTP password is.
        EMAIL: bindings.sendEmail(),
        // the database, on every stage: .server/pg/db-pool.ts opens a
        // node-postgres pool on this binding's connectionString and fails when
        // it is missing, with no other route to the database.
        HYPERDRIVE: hyperdrive_binding(stage.hyperdrive_id),
        // Service Bindings to the hosting layer
        // (.server/hosting/client.ts, .server/hosting/ingress.ts), on the
        // stages that have one
        ...(stage.hosting_platform && stage.hosting_dispatcher
          ? {
              HOSTING_CONTROL: bindings.worker({
                worker: stage.hosting_platform,
                exportName: "HostingControl",
              }),
              TENANT_INGRESS: bindings.worker({
                worker: stage.hosting_dispatcher,
                exportName: "TenantIngress",
              }),
            }
          : {}),
        ...rate_limit_bindings,
        // producers (.server/kit/queue-cf.ts, workers/queue.ts)
        QUEUE: bindings.queue({ name: stage.queue }),
        QUEUE_DLQ: bindings.queue({ name: stage.queue_dlq }),
        ...secret_bindings,
        // every text var is declared here and the dashboard is not their
        // source: cf has no `keep_vars` equivalent, so a deploy replaces the
        // worker's text variables with exactly these. a new var goes in
        // STAGING_VARS and PRODUCTION_VARS (SHARED_VARS when every stage takes
        // the same value); TEST_VARS takes STAGING_VARS minus
        // HOSTED_SITE_ORIGIN_OVERRIDES, so a staging var the test stage must not
        // hold is removed there. workers/cloudflare-config.test.ts allows
        // only the expected differences between staging's and production's
        // text-var keys.
        ...text_bindings,
      },
    },
  };
});

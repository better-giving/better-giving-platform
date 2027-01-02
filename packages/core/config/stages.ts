// what every worker of a stage shares: its text vars and the storage, queue,
// database, hosting layer and nowpayments relay it binds. read by
// apps/platform's and apps/partner-api's cloudflare.config.ts, so the two
// workers of a stage can never run on different settings, and by
// apps/nowpayments-relay's, which names the relay and its host from here.
//
// config files only. @cloudflare/vite-plugin adds every file a config imports to
// Vite's server.fs.deny, so app or worker code that imports this one fails in
// local dev.
//
// none of the values are secrets. a secret is declared by name in the config of
// the worker that holds it.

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
  EMAIL_SKIP_RESERVED: "on",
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
  ROBOTS_NOINDEX: "on",
  SITE_DOMAIN: "better-giving.dev",
  SLACK_OPTIONAL: "on",
  // staff mail about test money: one inbox, and a subject that says so
  STAFF_ACTIVITY_EMAILS: "bot-inbox@better-giving.dev",
  STAFF_GRANTS_EMAILS: "bot-inbox@better-giving.dev",
  STAFF_INBOX_EMAILS: "bot-inbox@better-giving.dev",
  STAFF_SUBJECT_PREFIX: "[Test]",
  STRIPE_SUBS_PRODUCT_ID: "prod_UkfMlhVhKp1OfO",
  UPLOADS_PUBLIC_URL: "https://cdn.staging.better.giving",
  WISE_API_URL: "https://api.wise-sandbox.com",
  WISE_BALANCE_ID_USD: "345855",
  WISE_PROFILE_ID: "29814520",
} as const satisfies Record<string, string> & { ROBOTS_NOINDEX?: "on" };

// test.better.giving: where a change headed to `main` is checked before it
// merges. it takes staging's sandbox services with its own address, storage
// and database, declares no origin override and binds no hosting worker
const { HOSTED_SITE_ORIGIN_OVERRIDES: _, ...SANDBOX_VARS } = STAGING_VARS;
const TEST_VARS = {
  ...SANDBOX_VARS,
  STAGE: "test",
  AI_GATEWAY_ID: "bg-platform-test",
  // a test-only copy of the 2026 agreement, marked as a test on the page
  ANVIL_FSA_2026_TEMPLATE_ID: "3mSQtymFZjhPwQDF5dd0",
  BASE_URL: "https://test.better.giving",
  SITE_DOMAIN: "test.better.giving",
  // Cloudflare's always-pass test key: it passes only with the matching test
  // secret, TURNSTILE_TEST_SECRET_PASS in ../lib/turnstile.ts
  // (developers.cloudflare.com/turnstile/troubleshooting/testing/)
  TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  UPLOADS_PUBLIC_URL: "https://pub-4e6bd7d052cf435481240dbdb2446a89.r2.dev",
} as const satisfies Record<string, string> & { ROBOTS_NOINDEX?: "on" };

// production carries no sandbox host: a production deploy that fell back to
// one would take real money against a sandbox. OWED_DEDUCTIONS is on here only
const PRODUCTION_VARS = {
  ...SHARED_VARS,
  ...plans(PRODUCTION_PLANS),
  STAGE: "production",
  AI_GATEWAY_ID: "better-giving-platform",
  ANVIL_FSA_2026_TEMPLATE_ID: "tzKD466ncuqYRSZHOCLL",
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
  // apps/platform's deployed Worker gets the same three secrets from the
  // PRODUCTION_SECRETS in its cloudflare.config.ts.
  REQUIRED_KEYS: "SLACK_BOT_TOKEN,SMTP_PASSWORD,HUBSPOT_ACCESS_TOKEN",
  SENTRY_DSN:
    "https://ead2ababab4f46419de70f8fbe9911c0@bugsink-justin.fly.dev/1",
  SITE_DOMAIN: "better.giving",
  STAFF_ACTIVITY_EMAILS:
    "tim@better.giving,justin@better.giving,chauncey@better.giving,hi@better.giving",
  STAFF_GRANTS_EMAILS:
    "tim@better.giving,chauncey@better.giving,justin@better.giving",
  STAFF_INBOX_EMAILS: "hi@better.giving",
  STRIPE_SUBS_PRODUCT_ID: "prod_PW6kMSVO5VIITC",
  UPLOADS_PUBLIC_URL: "https://cdn.better.giving",
  WISE_API_URL: "https://api.wise.com",
  WISE_BALANCE_ID_USD: "69725376",
  WISE_PROFILE_ID: "45012460",
} as const satisfies Record<string, string> & { ROBOTS_NOINDEX?: "on" };

// the first 8 characters of the commit the build runs on: Workers Builds sets
// WORKERS_CI_COMMIT_SHA (developers.cloudflare.com/workers/ci-cd/builds/configuration/).
// connector hello and the error reporter read it as RELEASE. a build outside
// Workers Builds (a hand-run deploy) has no sha, so RELEASE is left undeclared:
// a "dev" string would beat the reporter's own fallbacks and group every event
// under it, while an unset RELEASE is what hello already reports as "dev".
export const RELEASE = (process.env.WORKERS_CI_COMMIT_SHA ?? "")
  .trim()
  .slice(0, 8);

// the environment is picked when the app is built, not when it is deployed:
// `CLOUDFLARE_ENV=production cf build` picks the production stage,
// `CLOUDFLARE_ENV=test` the test stage, and unset, empty, or `staging` picks
// staging; any other value throws at build time. vite's own mode can't
// pick it: a bare build is mode "production" too, and the mode also selects
// which `.env.<mode>` file the build reads (check-env.ts). cf does not merge
// stages, so each stage entry is complete.
//
// an entry holds what the stage's workers share. a worker's own name, secrets and
// triggers are in its own cloudflare.config.ts
const STAGES = {
  staging: {
    // each worker that sends work puts it on this queue; apps/platform's worker
    // consumes it
    queue: "bg-platform-staging-queue",
    uploads_bucket: "bg-platform-blob-public-staging",
    docs_bucket: "bg-platform-blob-private-staging",
    // account-level Hyperdrive config on neon's direct host (not the pooler),
    // with query caching off. ids are references, not secrets.
    hyperdrive_id: "2cf3ba18b52e4d5c8aeda999b63ffbac",
    hosting_platform: "hosting-platform-staging",
    hosting_dispatcher: "hosting-dispatcher-staging",
    // apps/nowpayments-relay's worker for this stage's NOWPAYMENTS_API_URL
    // host. staging and test share the sandbox one
    nowpayments_relay: "bg-nowpayments-relay-sandbox",
    vars: STAGING_VARS,
  },
  test: {
    queue: "bg-platform-test-queue",
    uploads_bucket: "bg-platform-blob-public-test",
    docs_bucket: "bg-platform-blob-private-test",
    hyperdrive_id: "86438f0fa90d4cca9bc77fa1b13e8f68",
    hosting_platform: null,
    hosting_dispatcher: null,
    nowpayments_relay: "bg-nowpayments-relay-sandbox",
    vars: TEST_VARS,
  },
  production: {
    queue: "better-giving-platform-queue",
    uploads_bucket: "bg-platform-blob-public",
    docs_bucket: "bg-platform-blob-private",
    hyperdrive_id: "c016e85fa44e49d1bffac9e77c05e3c5",
    hosting_platform: "hosting-platform",
    hosting_dispatcher: "hosting-dispatcher",
    nowpayments_relay: "bg-nowpayments-relay",
    vars: PRODUCTION_VARS,
  },
} as const;

export const resolve_stage = (env: string | undefined): keyof typeof STAGES => {
  if (!env || env === "staging") return "staging";
  if (env === "production" || env === "test") return env;
  throw new Error(
    `Unrecognized CLOUDFLARE_ENV "${env}": expected staging, test, or production`
  );
};

export const stage_name = resolve_stage(process.env.CLOUDFLARE_ENV);
export const stage = STAGES[stage_name];

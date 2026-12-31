// read by `cf` and @cloudflare/vite-plugin when the build runs.
//
// the server reads its configuration from process.env, which workerd fills
// from text bindings and secrets under nodejs_compat
// (nodejs_compat_populate_process_env, on from compatibility date
// 2025-04-01). the key list is @/env.ts's SERVER_KEYS plus the optional keys
// $/env.ts reads; the VITE_* keys and the build-only ones
// (ASSET_BASE_URL, ASSETS_S3_*, SENTRY_AUTH_TOKEN, SENTRY_PROJECT) are read by
// the build from the shell and `.env*` files, never by the worker.
// DATABASE_URL_UNPOOLED is migrate's alone, and migrations do not run from the
// worker; staging's and test's workers hold it as a secret.
//
// every text var the worker holds is declared per stage in
// packages/core/config/stages.ts, and every secret below. `cf deploy` replaces
// the worker's text variables with exactly these, so a var set only in the
// dashboard is gone on the next deploy. none of the values are secrets. a
// secret is declared by name; its value is set outside the config, with
// `cf workers secrets update <NAME> --worker <worker>`. declare one on a stage
// only when that stage's worker holds it. @/env.ts OPTIONAL_KEYS describes the
// defaults for missing settings. No stage sets CONNECTOR_ORIGINS or
// AGENT_DONATION_TOKEN; hosting uses the HOSTING_CONTROL Service Binding
// instead of HOSTING_URL / HOSTING_TOKEN.
import { bindings, defineConfig, exports, triggers } from "cf/config";
import {
  RELEASE,
  stage,
  stage_name,
} from "../../packages/core/config/stages.ts";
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
  // $/read-statement.ts. @/env.ts OPTIONAL_KEYS, but declared here, so set it
  // on every stage's worker before this config deploys
  "ANTHROPIC_API_KEY",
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
  // /api/auth limit. @/env.ts OPTIONAL_KEYS: the app runs without it, but a
  // deploy that declares a secret expects the worker to hold it, so set it on
  // every stage's worker before this config deploys
  "DASH_BYPASS_KEY",
  // $/turnstile.ts: verifies public-form Turnstile tokens via siteverify.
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

// what only this worker has on each stage. what it shares with the stage's other
// workers is in packages/core/config/stages.ts
const WORKERS = {
  staging: {
    name: "bg-platform-staging",
    rate_limit_prefix: 28300,
    queue_dlq: "bg-platform-staging-dlq",
    crons: [...CRON_SCHEDULES, PARTNER_CRON],
    custom_domain_only: false,
    secrets: [...SECRETS, ...STAGING_SECRETS],
  },
  test: {
    name: "bg-platform-test",
    rate_limit_prefix: 28320,
    queue_dlq: "bg-platform-test-dlq",
    // no schedule: a cron run every few minutes keeps the test database awake
    crons: [],
    // `cf deploy` turns the workers.dev and preview addresses on when the
    // config leaves them out
    custom_domain_only: true,
    secrets: [...SECRETS, ...STAGING_SECRETS],
  },
  production: {
    name: "better-giving-platform",
    rate_limit_prefix: 28310,
    queue_dlq: "better-giving-platform-dlq",
    crons: [...CRON_SCHEDULES],
    custom_domain_only: false,
    secrets: [...SECRETS, ...PRODUCTION_SECRETS],
  },
} as const;
const own = WORKERS[stage_name];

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
      namespace: `${own.rate_limit_prefix}${i + 1}`,
      simple: { limit, period },
    }),
  ])
);

const secret_bindings = Object.fromEntries(
  own.secrets.map((name) => [name, bindings.secret()])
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
      name: preview_upload ? "better-giving-platform" : own.name,
      // the newest date the pinned workerd supports
      compatibilityDate: "2026-12-01",
      // fetch_redirect_error: `redirect: "error"` (connector, hosting client)
      // rejects without it until the 2026-12-22 default
      compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
      entrypoint,
      ...(own.custom_domain_only && !preview_upload
        ? { workersDev: false, previewUrls: false }
        : {}),
      // logs and traces persist to Workers Observability next to bugsink, which
      // stays the error tracker. @/errors/report.ts logs one json object per
      // report, so its fields are indexed there. redactQueryString drops query
      // strings from logged and traced urls: finnhub (`?token=` in
      // $/kit/finnhub.ts), openexchange (`?app_id=` in
      // src/routes/api.cron.currencies/handler.ts), magic-link
      // (src/.server/auth/login-link.ts, src/.server/auth/resume-link.ts),
      // password-reset (src/.server/auth/password-reset.ts) and photo-upload
      // (src/routes/photo-upload.tsx) urls carry keys or tokens in query
      // params; outgoing hosted photo uploads pass the site token in the
      // Authorization header ($/connector/hosted-photo.ts). server source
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
              ...own.crons.map((schedule) => triggers.scheduled({ schedule })),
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
                deadLetterQueue: own.queue_dlq,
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
        // Cloudflare Workers AI + AI Gateway binding ($/cloudflare-ai.ts,
        // $/clef.ts): routes Clef 2 layout decisions and spam checks
        // through the stage's AI_GATEWAY_ID with no gateway token secret.
        AI: bindings.ai(),
        // two buckets ($/blob-store.ts), so a public domain can never
        // reach a document: UPLOADS_BUCKET holds the `u/` uploads and is the one
        // UPLOADS_PUBLIC_URL serves; DOCS_BUCKET holds the private documents,
        // gets no public domain or r2.dev url, and is read only through
        // /api/docs.
        UPLOADS_BUCKET: bindings.r2({ name: stage.uploads_bucket }),
        DOCS_BUCKET: bindings.r2({ name: stage.docs_bucket }),
        // mail ($/email-transport.ts), sent through Cloudflare Email
        // Service. until the sending domain (the one in packages/brand EMAILS.hi)
        // is onboarded and verified there, every send fails with
        // E_SENDER_DOMAIN_NOT_* and is logged; when EMAIL_OPTIONAL=on it is
        // skipped, as a missing SMTP password is.
        EMAIL: bindings.sendEmail(),
        // the database, on every stage: $/pg/db-pool.ts opens a
        // node-postgres pool on this binding's connectionString and fails when
        // it is missing, with no other route to the database.
        HYPERDRIVE: hyperdrive_binding(stage.hyperdrive_id),
        // Service Bindings to the hosting layer
        // ($/hosting/client.ts, $/hosting/ingress.ts), on the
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
        // the stage's nowpayments relay ($/kit/nowpayments.ts), since
        // nowpayments refuses requests sent from a Worker. the relay is
        // deployed on its own and must exist before this worker deploys
        // (apps/nowpayments-relay/cloudflare.config.ts). `cf dev` runs no
        // local relay, so crypto requests fail there
        NOWPAYMENTS_RELAY: bindings.worker({ worker: stage.nowpayments_relay }),
        ...rate_limit_bindings,
        // producers ($/kit/queue-cf.ts, workers/queue.ts)
        QUEUE: bindings.queue({ name: stage.queue }),
        QUEUE_DLQ: bindings.queue({ name: own.queue_dlq }),
        ...secret_bindings,
        // every text var is declared here and the dashboard is not their
        // source: cf has no `keep_vars` equivalent, so a deploy replaces the
        // worker's text variables with exactly these. a new var goes in
        // packages/core/config/stages.ts: STAGING_VARS and PRODUCTION_VARS
        // (SHARED_VARS when every stage takes the same value); TEST_VARS takes
        // STAGING_VARS minus HOSTED_SITE_ORIGIN_OVERRIDES, so a staging var the
        // test stage must not hold is removed there.
        // workers/cloudflare-config.test.ts allows only the expected
        // differences between staging's and production's text-var keys.
        ...text_bindings,
      },
    },
  };
});

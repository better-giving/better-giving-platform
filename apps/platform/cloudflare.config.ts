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
// worker.
//
// optional secrets, set with `cf workers secrets update <NAME> --worker <worker>`
// where a stage wants them (lib/env.ts OPTIONAL_KEYS says what each one's
// absence does; production requires the first three):
//   SLACK_BOT_TOKEN, SMTP_PASSWORD, HUBSPOT_ACCESS_TOKEN,
//   STRIPE_CONNECT_WEBHOOK_SECRET, ALCHEMY_SIGNING_KEY_ETH_MAINNET,
//   ALCHEMY_SIGNING_KEY_BNB_MAINNET, HOSTING_TOKEN (with HOSTING_URL),
//   AGENT_DONATION_TOKEN, NONPROFITS_API_KEY, BLOB_PRIVATE_READ_WRITE_TOKEN,
//   CONNECTOR_CURSOR_SECRET
import { bindings, defineConfig, triggers } from "cf/config";

import * as entrypoint from "./workers/app.ts" with { type: "cf-worker" };

// the secrets every stage needs: names only. values go in with
// `cf workers secrets update <NAME> --worker <worker>`.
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
  "AI_GATEWAY_API_KEY",
  "BETTER_AUTH_API_KEY",
  "COINGECKO_API_KEY",
  "FINNHUB_API_KEY",
  "OPENEXCHANGE_APP_ID",
  "QSTASH_TOKEN",
  "QSTASH_CURRENT_SIGNING_KEY",
  "QSTASH_NEXT_SIGNING_KEY",
  "BLOB_READ_WRITE_TOKEN",
] as const;

const secrets = Object.fromEntries(
  SECRETS.map((name) => [name, bindings.secret()])
);

// the environment is picked when the app is built, not when it is deployed:
// `CLOUDFLARE_ENV=production cf build` makes the worker `better-giving-platform`
// and deploys carry that build's output. unset, or anything else, is the
// staging worker, so a bare build and deploy can only ever be staging. vite's
// own mode can't pick it: a bare build is mode "production" too, and the mode
// also selects which `.env.<mode>` file the build reads (utils/check-env.ts).
// cf does not merge stages, so each is complete: production restates every
// binding and secret, carries no sandbox host, and names no staging bucket.
const is_production = process.env.CLOUDFLARE_ENV === "production";

export default defineConfig({
  worker: {
    name: is_production ? "better-giving-platform" : "bg-platform-staging",
    // the newest date the pinned workerd supports
    compatibilityDate: "2026-12-01",
    // fetch_redirect_error: `redirect: "error"` (blob reads, site-auth,
    // connector) rejects without it until the 2026-12-22 default
    compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
    entrypoint,
    // logs and traces persist to Workers Observability next to bugsink, which
    // stays the error tracker. errors/report.ts logs one json object per
    // report, so its fields are indexed there. redactQueryString drops query
    // strings from logged and traced urls: fetch spans record the full url,
    // and finnhub calls carry the api key in `?token=` (.server/kit/finnhub.ts),
    // as inbound magic-link urls carry a sign-in token
    // (src/.server/auth/resume-link.ts). there is no `upload_source_maps`
    // field: vite.config.ts sets the ssr environment's build.sourcemap, `cf
    // build` writes a partial manifest that lists no modules, and `cf deploy`,
    // reading it, scans the bundle folder and marks every `.map` a `sourcemap`
    // module (@cloudflare/build-output-utils scanModules), then uploads those
    // as `application/source-map` parts with the Worker (cf@1.0.0, on unless
    // the deploy is a temporary-account one). the client's maps are deleted
    // at build.
    observability: {
      enabled: true,
      redactQueryString: true,
      logs: { enabled: true },
      traces: { enabled: true },
    },
    // the jobs on each cron are SCHEDULE in workers/scheduled.ts, which a test
    // holds to this list; CRON_JOBS decides which of them run.
    // "*/10 * * * *" (partner-events) is a placeholder: qstash's schedule for
    // it is not in the repo.
    triggers: [
      triggers.scheduled({ schedule: "0 0 2,5,8,11,14,17,20,23,26,29 * *" }),
      triggers.scheduled({ schedule: "0 0 1 1,2,3,4,6,8,9,11 *" }),
      triggers.scheduled({ schedule: "*/10 * * * *" }),
    ],
    // the paid plan's ceiling, 5 min of cpu (default 30 s). worker-wide, so it
    // also bounds a request; a cron's wall time is 15 min, over the jobs'
    // 800 s maxDuration (developers.cloudflare.com/workers/platform/limits/)
    limits: { cpuMs: 300000 },
    env: {
      // two buckets (.server/blob-store.ts), so a public domain can never
      // reach a document: UPLOADS_BUCKET holds the `u/` uploads and is the one
      // UPLOADS_PUBLIC_URL serves; DOCS_BUCKET holds the private documents,
      // gets no public domain or r2.dev url, and is read only through
      // /api/docs.
      UPLOADS_BUCKET: bindings.r2({
        name: is_production
          ? "bg-platform-blob-public"
          : "bg-platform-blob-public-staging",
      }),
      DOCS_BUCKET: bindings.r2({
        name: is_production
          ? "bg-platform-blob-private"
          : "bg-platform-blob-private-staging",
      }),
      // mail (.server/email-transport.ts), sent through Cloudflare Email
      // Service. until the sending domain (the one in packages/brand EMAILS.hi)
      // is onboarded and verified there, every send fails with
      // E_SENDER_DOMAIN_NOT_* and is logged; off production it is skipped, as
      // a missing SMTP password is.
      EMAIL: bindings.sendEmail(),
      ...secrets,
      // `vars` holds only values this repo knows: every other non-secret key
      // the server reads (lib/env.ts SERVER_KEYS and OPTIONAL_KEYS) is set in
      // the dashboard for each stage before its first deploy. cf has no
      // `keep_vars` equivalent: a deploy replaces the worker's text variables
      // with the ones declared here, so check the first `cf deploy` against
      // the dashboard's before running it for a stage. RELEASE is set where
      // the deploy sets it; unset, connector hello reports release "dev".
      // production carries no sandbox host: a production deploy that fell back
      // to one would take real money against a sandbox.
      STAGE: bindings.text(is_production ? "production" : "staging"),
      ...(is_production
        ? {}
        : {
            PAYPAL_API_URL: bindings.text("https://api-m.sandbox.paypal.com"),
            WISE_API_URL: bindings.text("https://api.wise-sandbox.com"),
            NOWPAYMENTS_API_URL: bindings.text(
              "https://api-sandbox.nowpayments.io/v1"
            ),
          }),
    },
  },
});

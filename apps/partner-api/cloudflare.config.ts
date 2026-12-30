// read by `cf` and @cloudflare/vite-plugin when the build runs.
//
// the partner api's own worker. its stage's settings, database, storage and queue
// come from packages/core/config/stages.ts, as apps/platform's worker's do.
// `cf deploy` replaces the worker's text variables with exactly the ones declared
// here.
//
// a secret is declared by name; its value is set outside the config, with
// `cf workers secrets update <NAME> --worker <worker>`, or by the first deploy's
// `--secrets-file` (AGENTS.md, Deploy). each has the same value as on the stage's
// platform worker: both read the same encrypted columns.
import { bindings, defineConfig, triggers } from "cf/config";
import {
  RELEASE,
  stage,
  stage_name,
} from "../../packages/core/config/stages.ts";
import * as entrypoint from "./workers/app.ts" with { type: "cf-worker" };

// only what the partner api's code reads: a worker holds no secret it has no use
// for
const SECRETS = [
  "APP_API_ENCRYPTION_KEY",
  "STRIPE_SECRET_KEY",
  "PAYPAL_CLIENT_SECRET",
  "WISE_API_TOKEN",
  "CHARIOT_API_KEY",
  "NOWPAYMENTS_API_KEY",
  "COINGECKO_API_KEY",
] as const;

// `zone` is the Cloudflare zone the stage's hosts belong to. `www` marks a stage
// whose site also answers on its www host
const WORKERS = {
  staging: {
    name: "bg-partner-api-staging",
    zone: "better-giving.dev",
    www: true,
    secrets: SECRETS,
  },
  test: {
    name: "bg-partner-api-test",
    zone: "better.giving",
    www: false,
    secrets: SECRETS,
  },
  production: {
    name: "bg-partner-api",
    zone: "better.giving",
    www: true,
    secrets: [...SECRETS, "SLACK_BOT_TOKEN"],
  },
} as const;
const own = WORKERS[stage_name];
const site = stage.vars.SITE_DOMAIN;
const hosts = own.www ? [site, `www.${site}`] : [site];

const text_bindings = Object.fromEntries(
  Object.entries({
    ...stage.vars,
    ...(RELEASE ? { RELEASE } : {}),
  }).map(([name, value]) => [name, bindings.text(value)])
);
const secret_bindings = Object.fromEntries(
  own.secrets.map((name) => [name, bindings.secret()])
);

export default defineConfig({
  worker: {
    name: own.name,
    // the same runtime as apps/platform's worker, whose code this one shares
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
    entrypoint,
    // every other path on these hosts goes to apps/platform's worker, by a custom
    // domain or a wider route. a route is matched before a custom domain, and the
    // most specific route first, so these paths come here. deploying this worker
    // is what moves them; the platform's deploy scripts do it, after the migration
    // and before their own worker.
    triggers: hosts.map((host) =>
      triggers.fetch({ pattern: `${host}/api/partner/v1/*`, zone: own.zone })
    ),
    // no address besides the routes
    workersDev: false,
    previewUrls: false,
    // enabled, so the build also emits the server source maps the deploy uploads.
    // query strings stay out of the logs: coingecko's and an events cursor's urls
    // carry values that don't belong there
    observability: {
      enabled: true,
      redactQueryString: true,
      logs: { enabled: true },
      traces: { enabled: true },
    },
    limits: { cpuMs: 300000 },
    env: {
      // $/pg/db-pool.ts has no other route to the database
      HYPERDRIVE: bindings.hyperdrive({ id: stage.hyperdrive_id }),
      // $/blob-store.ts
      UPLOADS_BUCKET: bindings.r2({ name: stage.uploads_bucket }),
      DOCS_BUCKET: bindings.r2({ name: stage.docs_bucket }),
      // work this worker queues ($/kit/queue-cf.ts) runs in apps/platform's
      // worker, the queue's only consumer
      QUEUE: bindings.queue({ name: stage.queue }),
      // $/hosting/client.ts and $/hosting/ingress.ts, on the stages with a
      // hosting layer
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
      // the stage's nowpayments relay ($/kit/nowpayments.ts), as on
      // apps/platform's worker
      NOWPAYMENTS_RELAY: bindings.worker({ worker: stage.nowpayments_relay }),
      ...text_bindings,
      ...secret_bindings,
    },
  },
});

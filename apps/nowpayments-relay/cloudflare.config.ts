// read by `cf` and @cloudflare/vite-plugin when the build runs.
//
// the nowpayments relay: nowpayments refuses requests sent from a Worker, so
// the platform and partner api workers of a stage send theirs, by the
// NOWPAYMENTS_RELAY Service Binding, to this worker, whose container sends
// them on. one relay per nowpayments host: staging and test share the sandbox
// relay, production has the live one. CLOUDFLARE_ENV picks it, as it does the
// stage of the other workers (packages/core/config/stages.ts).
//
// deployed on its own (`pnpm --filter nowpayments-relay run deploy` for the
// sandbox relay, `CLOUDFLARE_ENV=production pnpm --filter nowpayments-relay
// run deploy` for the live relay), never by the platform's deploy scripts: a
// worker that binds a relay fails to deploy until the relay exists. the
// container runs on through a deploy; the first request to the redeployed
// Durable Object replaces it if anything it was started with changed
// (src/relay.ts).
// the worker holds no secret: the caller's NOWPAYMENTS_API_KEY passes through.
import { bindings, defineConfig, defineContainer, exports } from "cf/config";
import { stage } from "../../packages/core/config/stages.ts";
import * as entrypoint from "./src/relay.ts" with { type: "cf-worker" };

const name = stage.nowpayments_relay;

// the durable-object scheduling policy lets the Durable Object start the
// container from an image Cloudflare provides, so nothing is built or pushed
// at deploy (src/relay.ts)
const container = defineContainer({
  name,
  schedulingPolicy: "durable-object",
  ssh: { enabled: false },
});

export default defineConfig({
  worker: {
    name,
    compatibilityDate: "2026-12-01",
    entrypoint,
    // no address: only a Service Binding reaches it
    workersDev: false,
    previewUrls: false,
    // the worker logs a line with no query for each request it forwards, once
    // a response is back (for a forwarded call, headers back; the body may
    // still be streaming); one whose caller has gone may leave none.
    // redactQueryString keeps the request url's query out of the stored logs.
    // traces stay off to keep telemetry volume low because each request's
    // single structured log line already carries method, path, status and
    // duration (traces never record auth headers or bodies)
    observability: {
      enabled: true,
      redactQueryString: true,
      logs: { enabled: true, invocationLogs: false },
      traces: { enabled: false },
    },
    // one instance serves every request; the worker reaches it through
    // `ctx.exports`, so it needs no binding
    exports: {
      Relay: exports.durableObject({ storage: "sqlite", container }),
    },
    env: {
      // the host the stage's own workers are set to call, so the relay can
      // never send a stage's key to the other host
      UPSTREAM: bindings.text(new URL(stage.vars.NOWPAYMENTS_API_URL).origin),
      // past the 15-minute coin list refresh, so a stage with that cron keeps
      // its container running
      IDLE_MS: bindings.text("1200000"),
    },
  },
  containers: [container],
});

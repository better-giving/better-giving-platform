// the server's sentry sdk: workerd runs @sentry/cloudflare, and the browser
// keeps @sentry/react-router (entry.client.tsx). entry.server.tsx takes init and
// requestDataIntegration from here; report.ts, which both sides import, calls
// captureException from @sentry/core, the layer both sdks share.
import type { CloudflareOptions } from "@sentry/cloudflare";
import { release } from "$/env";

export { captureException, requestDataIntegration } from "@sentry/cloudflare";

let options: CloudflareOptions | undefined;

/** @sentry/cloudflare has no process-wide init: withSentry (workers/app.ts)
 * starts a client per request from `sentry_options`, so init keeps entry.server's
 * options for it */
export function init(given: CloudflareOptions): void {
  options = given;
}

/** withSentry's options. disabled until init has run: handed nothing, the sdk
 * falls back to the SENTRY_DSN var and would report from every stage, where
 * entry.server reports from production only. the release is the deploy's
 * RELEASE var, where on vercel the sentry vite plugin injects it at build */
export const sentry_options = (): CloudflareOptions =>
  options
    ? { ...options, release: release() ?? options.release }
    : { enabled: false };

// the sentry sdk server code reaches on the cloudflare target: the server build
// resolves `@sentry/react-router` here (WORKERS_SWAPS in
// plugins/workers-swaps.ts), and the browser build keeps that package. it
// exports the names server code calls on it — entry.server.tsx's init and requestDataIntegration, report.ts's
// captureException.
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

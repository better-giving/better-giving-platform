import type { Plugin } from "vite";

// the cloudflare build's server environment resolves each of these to its
// `.workers` module, which keeps node-only code (node:stream,
// @react-router/node, ws, the node sentry sdk) out of the worker bundle. the
// swap matches the specifier, not the resolved file, so every import of one is
// spelled exactly this way. the browser build swaps nothing: its
// `@sentry/react-router` stays the browser sdk.
export const WORKERS_SWAPS: Record<string, string> = {
  "#/.server/render-html": "#/.server/render-html.workers",
  "$/pg/db-pool": "$/pg/db-pool.workers",
  "#/.server/auth/ip-headers": "#/.server/auth/ip-headers.workers",
  "$/blob-store": "$/blob-store.workers",
  "$/email-transport": "$/email-transport.workers",
  "$/partner/webhook-transport": "$/partner/webhook-transport.workers",
  "@sentry/react-router": "#/errors/sentry.workers",
};

export const workers_swaps = (): Plugin => ({
  name: "workers-swaps",
  enforce: "pre",
  applyToEnvironment: (environment) => environment.name !== "client",
  async resolveId(source, importer, options) {
    const swapped = WORKERS_SWAPS[source];
    if (!swapped) return null;
    const resolved = await this.resolve(swapped, importer, {
      ...options,
      skipSelf: true,
    });
    // a swap that resolves to nothing would let Vite fall through to the node
    // module and bundle it into the worker with no error
    if (!resolved) this.error(`workers swap: ${swapped} does not resolve`);
    return resolved;
  },
});

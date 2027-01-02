import type { Plugin } from "vite-plus";

export const ROBOTS_HEADERS_CONTENT = "/*\n  X-Robots-Tag: noindex, nofollow\n";

/** Emits Cloudflare Static Assets `_headers` on non-indexing stages so static
 * files in `public/` carry `X-Robots-Tag: noindex, nofollow` alongside Worker responses. */
export function robots_headers(enabled: boolean): Plugin | false {
  if (!enabled) return false;
  return {
    name: "robots-headers",
    apply: "build",
    generateBundle() {
      if (this.environment.name !== "client") return;
      this.emitFile({
        type: "asset",
        fileName: "_headers",
        source: ROBOTS_HEADERS_CONTENT,
      });
    },
  };
}

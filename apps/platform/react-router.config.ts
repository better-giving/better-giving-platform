import path from "node:path";
import type { Config } from "@react-router/dev/config";
import { sentryOnBuildEnd } from "@sentry/react-router";
import { uploads_sourcemaps } from "./lib/env";
import { BUGSINK_URL } from "./utils/bugsink";

export default {
  ssr: true,
  appDirectory: "src",
  buildEnd: async (args) => {
    // `cf build` writes the client to the Worker's assets folder under
    // .cloudflare/output, not to build/client: the plugin overrides the client
    // environment's outDir. its parent holds the assets and the server bundle
    // together, the one directory sentry's upload needs to see, because
    // @cloudflare/vite-plugin puts both under the entry Worker's `default`
    // folder (workers/default/{assets,bundle}); a plugin that names that
    // folder after the Worker splits them.
    const client_dir = path.resolve(
      args.viteConfig.root,
      args.viteConfig.environments.client.build.outDir
    );
    // the same predicate vite.config.ts gates map emission and the upload
    // plugin on: sentryOnBuildEnd reads its options off that plugin, so either
    // the two agree or this call destructures a config that was never set.
    if (uploads_sourcemaps(process.env)) {
      // sentryOnBuildEnd builds its own sentry-cli and forwards only authToken,
      // org and project — never the instance url — so without this every call
      // it makes resolves against sentry.io and 404s on an org that only
      // exists here.
      process.env.SENTRY_URL = BUGSINK_URL;
      await sentryOnBuildEnd({
        ...args,
        reactRouterConfig: {
          ...args.reactRouterConfig,
          buildDirectory: path.dirname(client_dir),
        },
      });
    }
    // when assets are served from a durable origin (vite base is not "/"; see
    // vite.config.ts), mirror the content-hashed client assets to r2 (or to
    // vercel blob when the base is a blob host), so cached html never 404s on a
    // rotated-out deployment's assets. throws on error so a deploy never ships
    // html pointing at un-uploaded assets.
    const base = args.viteConfig.base;
    if (base !== "/") {
      const { upload_client_assets } = await import(
        "./utils/upload-client-assets"
      );
      await upload_client_assets(base, {
        dir: path.join(client_dir, "assets"),
      });
    }
  },
} satisfies Config;

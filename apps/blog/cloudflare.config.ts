import { defineConfig } from "cf/config";

// the studio is a static SPA (`sanity build` -> ./dist) served by Workers
// Static Assets, with no Worker code. deploy it as `cf deploy ./dist`.
export default defineConfig({
  worker: {
    name: "better-giving-blog",
    compatibilityDate: "2026-12-10",
    assets: { notFoundHandling: "single-page-application" },
  },
});

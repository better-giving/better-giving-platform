import { defineConfig } from "cf/config";

import * as entrypoint from "./workers/app.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "better-giving-docs",
    compatibilityDate: "2026-12-10",
    entrypoint,
    observability: { enabled: true },
  },
});

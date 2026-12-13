import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";
import { build_task, define_tasks, typecheck_task } from "../../vite.tasks.ts";

// only `cf build` reads this file; the studio itself is bundled by
// `sanity build` into ./dist. this build repackages that folder as the
// Worker's static assets, so run `sanity build` first.
export default defineConfig({
  ...define_tasks({
    "task:build": build_task({ command: "sanity build" }),
    "task:typecheck": typecheck_task({ command: "tsc --noEmit" }),
  }),
  publicDir: "dist",
  plugins: [cloudflare()],
});

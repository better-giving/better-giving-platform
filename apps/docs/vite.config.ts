/// <reference types="vite/client" />
import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite-plus";
import { build_task, define_tasks, typecheck_task } from "../../vite.tasks.ts";

export default defineConfig({
  ...define_tasks({
    "task:build": build_task({
      command: "cf build",
      extra_env: ["VITE_BG_FORM_ID"],
    }),
    "task:typecheck": typecheck_task({
      command: "react-router typegen && tsc --noEmit",
    }),
  }),
  // resolve the `#/` -> src/* tsconfig path alias (used across src). matches
  // platform's setup; required for the dev ssr module runner to find them.
  // `dedupe` keeps one react-router (docs' v8) in the bundle: the ui package
  // imports it too, from its own v7 dev copy, and two copies would split the
  // router context its `<Button to>` reads.
  resolve: { tsconfigPaths: true, dedupe: ["react-router"] },
  // the worker runs in workerd as the react-router ssr environment; the
  // worker's name, entrypoint and compat date come from cloudflare.config.ts.
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    reactRouter(),
    tailwind(),
  ],
});

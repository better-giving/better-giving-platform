/// <reference types="vite/client" />
import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  // resolve the `#/` -> src/* tsconfig path alias (used across src). matches
  // platform's setup; required for the dev ssr module runner to find them.
  resolve: { tsconfigPaths: true },
  // the worker runs in workerd as the react-router ssr environment; the
  // worker's name, entrypoint and compat date come from cloudflare.config.ts.
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    reactRouter(),
    tailwind(),
  ],
});

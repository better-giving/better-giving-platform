import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// only `cf build` reads this file; the studio itself is bundled by
// `sanity build` into ./dist. this build repackages that folder as the
// Worker's static assets, so run `sanity build` first.
export default defineConfig({
  publicDir: "dist",
  plugins: [cloudflare()],
});

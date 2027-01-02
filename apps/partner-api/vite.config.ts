import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";
import { check_env } from "../../packages/core/config/check-env";
import { node_tests } from "../../packages/core/config/node-tests";
import {
  build_task,
  define_tasks,
  is_task_graph_read,
  test_task,
  typecheck_task,
} from "../../vite.tasks.ts";

export default defineConfig((config) => {
  const is_test = !!process.env.VITEST;
  // a dev server wants every key and a build the client ones, which
  // readiness.ts reads. `vp run` evaluates this function too, to read the tasks,
  // in shells that have neither.
  if (!is_test && !is_task_graph_read()) {
    check_env(
      config.mode,
      true,
      config.command === "build" ? "build" : "serve"
    );
  }
  return {
    // one set of `.env*` files for the repo, apps/platform's: check-env.ts reads
    // them there, and vite fills `import.meta.env` from here
    envDir: fileURLToPath(new URL("../platform", import.meta.url)),
    server: { port: 4210, strictPort: true },
    resolve: { tsconfigPaths: true },
    // imported lazily, so vitest never loads workerd. the worker's name,
    // entrypoint and compat date come from cloudflare.config.ts.
    plugins: [
      !is_test &&
        import("@cloudflare/vite-plugin").then(({ cloudflare }) =>
          cloudflare()
        ),
    ],
    ...define_tasks({
      "task:build": build_task({
        command: "cf build",
        // CLOUDFLARE_ENV selects stage.vars and WORKERS_CI_COMMIT_SHA sets
        // RELEASE in cloudflare.config.ts; ROBOTS_NOINDEX is forwarded for
        // build-time check_env validation
        extra_env: [
          "CLOUDFLARE_ENV",
          "WORKERS_CI_COMMIT_SHA",
          "ROBOTS_NOINDEX",
        ],
      }),
      "task:test": test_task({ command: "vp test run --bail 1" }),
      "task:typecheck": typecheck_task({ command: "tsc --noEmit" }),
    }),
    test: node_tests(["src", "workers"]),
  };
});

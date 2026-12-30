import { defineConfig } from "vite-plus";
import { worker_mock } from "../../packages/core/config/node-tests";
import {
  build_task,
  define_tasks,
  test_task,
  typecheck_task,
} from "../../vite.tasks.ts";

export default defineConfig(() => {
  const is_test = !!process.env.VITEST;
  return {
    // imported lazily, so vitest never loads workerd. the worker's name,
    // entrypoint and container come from cloudflare.config.ts
    plugins: [
      !is_test &&
        import("@cloudflare/vite-plugin").then(({ cloudflare }) =>
          cloudflare()
        ),
    ],
    ...define_tasks({
      "task:build": build_task({
        command: "cf build",
        // the stage picks which relay, and which nowpayments host, is built
        extra_env: ["CLOUDFLARE_ENV"],
      }),
      "task:test": test_task({ command: "vp test run --bail 1" }),
      "task:typecheck": typecheck_task({ command: "tsc --noEmit" }),
    }),
    test: {
      environment: "node" as const,
      include: ["src/**/*.test.ts"],
      alias: worker_mock,
      restoreMocks: true,
    },
  };
});

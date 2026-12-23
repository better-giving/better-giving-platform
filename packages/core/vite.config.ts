import { defineConfig } from "vite-plus";
import { define_tasks, test_task, typecheck_task } from "../../vite.tasks.ts";
import { node_tests } from "./config/node-tests";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  ...define_tasks({
    "task:test": test_task({ command: "vp test run --bail 1" }),
    "task:typecheck": typecheck_task({ command: "tsc --noEmit" }),
  }),
  test: node_tests(["lib", ".server", "config"]),
});

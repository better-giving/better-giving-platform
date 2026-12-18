import { configDefaults, defineConfig } from "vite-plus";
import { define_tasks, test_task, typecheck_task } from "../../vite.tasks.ts";

export default defineConfig({
  ...define_tasks({
    "task:test": test_task({ command: "vp test run" }),
    "task:typecheck": typecheck_task({ command: "tsc --noEmit" }),
  }),
  test: {
    exclude: [
      ...configDefaults.exclude,
      ".agents/**",
      ".claude/**",
      "archive/**",
      "backup/**",
      "coverage/**",
      "dist/**",
      "results/**",
      "scratch/**",
    ],
    restoreMocks: true,
  },
});

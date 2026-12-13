import { defineConfig } from "vite-plus";
import { define_tasks, typecheck_task } from "../../vite.tasks.ts";

export default defineConfig({
  ...define_tasks({
    "task:typecheck": typecheck_task({ command: "tsc --noEmit" }),
  }),
});

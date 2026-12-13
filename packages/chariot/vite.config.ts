import { defineConfig } from "vite-plus";
import { build_task, define_tasks } from "../../vite.tasks.ts";

export default defineConfig({
  ...define_tasks({ "task:build": build_task({ command: "tsc" }) }),
});

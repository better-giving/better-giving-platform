import { defineConfig } from "vite-plus";
import {
  build_task,
  define_tasks,
  test_task,
  typecheck_task,
} from "../../vite.tasks.ts";

export default defineConfig({
  ...define_tasks({
    // vercel's buildCommand sets npm_config_include=dev so react-email's own
    // npm install keeps devDependencies; the filtered task env would drop it.
    "task:build": build_task({
      command: "email build --dir emails",
      extra_env: ["npm_config_include"],
    }),
    "task:test": test_task({
      command:
        "tsx --tsconfig ../../packages/emails/tsconfig.json --test scripts/npo-terms-notice.test.ts",
    }),
    "task:typecheck": typecheck_task({ command: "tsc --noEmit" }),
  }),
});

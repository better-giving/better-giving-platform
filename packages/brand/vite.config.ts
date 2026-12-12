import { define_tasks, test_task, typecheck_task } from "../../vite.tasks.ts";

export default define_tasks({
  "task:test": test_task({ command: "vitest --run" }),
  "task:typecheck": typecheck_task({ command: "tsc --noEmit" }),
});

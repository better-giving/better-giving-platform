import { define_tasks, typecheck_task } from "../../vite.tasks.ts";

export default define_tasks({
  "task:typecheck": typecheck_task({ command: "tsc --noEmit" }),
});

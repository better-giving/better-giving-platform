import { build_task, define_tasks } from "../../vite.tasks.ts";

export default define_tasks({ "task:build": build_task({ command: "tsup" }) });

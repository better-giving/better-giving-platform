import { createContext } from "react-router";

// the subset of workerd's ExecutionContext server code calls. the full type
// ships in the workers runtime types, which this project does not load: they
// redeclare dom globals the browser code types against.
export interface IWorkerCtx {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// the worker's own bindings. vars and secrets stay out: workerd mirrors them
// onto process.env, which is where .server/env.ts reads every key on both
// targets.
// biome-ignore lint/suspicious/noEmptyInterface: bindings land here as wrangler.jsonc gains them
export interface IWorkerEnv {}

export interface ICloudflare {
  env: IWorkerEnv;
  ctx: IWorkerCtx;
}

/** set by workers/app.ts on every request; never set on the vercel target, where reading it throws */
export const cloudflare_context = createContext<ICloudflare>();

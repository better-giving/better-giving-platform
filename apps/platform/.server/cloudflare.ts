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
// HYPERDRIVE is only ever bound on a stage that opts in, so it is optional: where it is absent
// the db connects straight to DATABASE_URL (.server/pg/db-pool.ts).
export interface IWorkerEnv {
  HYPERDRIVE?: { connectionString: string };
}

export interface ICloudflare {
  env: IWorkerEnv;
  ctx: IWorkerCtx;
}

// `cloudflare:workers` exists only inside workerd (and under vitest, where
// vite.config.ts aliases it). a node or bun script that imports shared server
// modules (jobs/layout-review.ts reaches email and blob storage through the
// auth and organization routes) cannot resolve it, so a static import would
// fail at load. here it is looked up once and its absence is the answer.
const workers = await import("cloudflare:workers").catch(() => undefined);

/** the worker's bindings, or undefined outside workerd */
export const worker_bindings = () => workers?.env;

/** set by workers/app.ts on every request; reading it outside one throws */
export const cloudflare_context = createContext<ICloudflare>();

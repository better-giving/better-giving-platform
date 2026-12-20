import { createContext } from "react-router";

// the subset of workerd's ExecutionContext server code calls. the full type
// ships in the workers runtime types, which this project does not load: they
// redeclare dom globals the browser code types against.
export interface IWorkerCtx {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// the subset of workerd's Fetcher service binding server code calls
export interface IFetcherBinding {
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
}

// the worker's own bindings. vars and secrets stay out: workerd mirrors them
// onto process.env, which is where .server/env.ts reads every key on both
// targets.
// every stage's worker declares HYPERDRIVE, and the db opens on its connection
// string with no fallback (.server/pg/db-pool.ts).
// HOSTING_CONTROL and TENANT_INGRESS are Service Bindings to the hosting layer
// (hosting-platform's HostingControl and hosting-dispatcher's TenantIngress).
// TENANT_INGRESS is declared on every stage; HOSTING_CONTROL only on a stage
// with hosting on (cloudflare.config.ts). both are optional here, which also
// suits unit tests.
export interface IWorkerEnv {
  HYPERDRIVE: { connectionString: string };
  HOSTING_CONTROL?: IFetcherBinding;
  TENANT_INGRESS?: IFetcherBinding;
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

/** trusted nonprofit id set only by `PartnerInternal.fetchForNpo` in
 * `workers/app.ts`. unforgeable from HTTP headers; null on public requests */
export const partner_internal_npo_context = createContext<number | null>(null);

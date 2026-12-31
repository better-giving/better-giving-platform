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
// onto process.env, which is where $/env.ts reads every key on both
// targets.
// every stage's worker declares HYPERDRIVE, and the db opens on its connection
// string with no fallback ($/pg/db-pool.ts).
// HOSTING_CONTROL and TENANT_INGRESS are Service Bindings to the hosting layer
// (hosting-platform's HostingControl and hosting-dispatcher's TenantIngress).
// optional: each app's cloudflare.config.ts declares them only on the stages
// that have a hosting layer, and unit tests run without them.
// NOWPAYMENTS_RELAY is the Service Binding to the stage's nowpayments relay
// (apps/nowpayments-relay). every stage's workers declare it; unit tests and
// node scripts run without it.
export interface IWorkerEnv {
  HYPERDRIVE: { connectionString: string };
  HOSTING_CONTROL?: IFetcherBinding;
  TENANT_INGRESS?: IFetcherBinding;
  NOWPAYMENTS_RELAY?: IFetcherBinding;
}

// `cloudflare:workers` exists only inside workerd (and under vitest, where
// packages/core/config/node-tests.ts aliases it). a node or bun script that
// imports shared server modules (apps/platform/jobs/layout-review.ts reaches
// email and blob storage through the auth and organization routes) cannot
// resolve it, so a static import would fail at load. here it is looked up once
// and its absence is the answer.
const workers = await import("cloudflare:workers").catch(() => undefined);

/** the worker's bindings, or undefined outside workerd */
export const worker_bindings = () => workers?.env;

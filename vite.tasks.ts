// shared task definitions for vite task (`vp run`). every member's
// vite.config.ts builds its `run.tasks` from these, so the cache key, the
// env list and the output list live in one place.
//
// a task is named `task:<name>`, not `<name>`: vite task refuses a task that
// shares a name with a package.json script, and the scripts stay because
// `pnpm --filter <pkg> build|test|typecheck`, the deploy scripts and the
// platform dashboards all call them. each member's script is a one-line
// `vp run task:<name>`; the root runs the tasks directly (`vp run -r
// task:<name>`), never through those scripts: a nested `vp run` expands its own
// copy of the dependency graph, so a shared dependency (ui's build) would run
// once per dependent, concurrently, and race on its own output.

import type { UserConfig } from "vite-plus";

// a cached task runs in a filtered env: it sees only the variables listed
// here (plus its default system list), and every variable in `cache.env` is
// part of the cache key. a var one member alone reads goes in that member's
// own `extra_env`, never this list: an entry here hashes into every member's
// build, so a per-commit value (VERCEL_GIT_COMMIT_SHA) would miss the cache
// for every package on each commit.
const build_env = [
  "STAGE",
  "BASE_URL",
  "APP_SLUG",
  "APP_NPO_ID",
  "APP_API_ENCRYPTION_KEY",
  "APP_SESSION_SECRET",
  "APP_COOKIE_SECRET",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_SUBS_PRODUCT_ID",
  "PAYPAL_API_URL",
  "PAYPAL_CLIENT_ID",
  "PAYPAL_CLIENT_SECRET",
  "PAYPAL_PRODUCT_ID",
  "PAYPAL_WEBHOOK_ID",
  "PAYPAL_PLANS_WEEKLY",
  "PAYPAL_PLANS_MONTHLY",
  "PAYPAL_PLANS_ANNUAL",
  "WISE_API_TOKEN",
  "WISE_API_URL",
  "WISE_PROFILE_ID",
  "WISE_BALANCE_ID_USD",
  "ANVIL_API_KEY",
  "ANVIL_FSA_TEMPLATE_ID",
  "ANVIL_ORG_SLUG",
  "ANVIL_WEBHOOK_TOKEN",
  "CHARIOT_API_KEY",
  "CHARIOT_API_URL",
  "CHARIOT_SIGNING_KEY",
  "NOWPAYMENTS_API_KEY",
  "NOWPAYMENTS_API_URL",
  "NOWPAYMENTS_IPN_SECRET",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "HUBSPOT_ACCESS_TOKEN",
  "HUBSPOT_FORMS_API",
  "HUBSPOT_PORTAL_ID",
  "HUBSPOT_SUBS_FORM_ID",
  "HUBSPOT_OWNER_ID",
  "HUBSPOT_DEAL_STAGE_ID",
  "SENTRY_DSN",
  "SENTRY_AUTH_TOKEN",
  "SENTRY_PROJECT",
  "AI_GATEWAY_ID",
  "BETTER_AUTH_API_KEY",
  "COINGECKO_API_KEY",
  "FINNHUB_API_KEY",
  "OPENEXCHANGE_APP_ID",
  "SMTP_PASSWORD",
  "ASSET_BASE_URL",
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "CRYPTO_DEPOSIT_ADDR_ETH",
  "CRYPTO_DEPOSIT_ADDR_EVM",
  "CRYPTO_DEPOSIT_ADDR_HBAR",
  "CRYPTO_DEPOSIT_ADDR_REEF",
  "VITE_APP_NAME",
  "VITE_BASE_URL",
  "VITE_STRIPE_PK",
  "VITE_PAYPAL_CLIENT_ID",
  "VITE_CHARIOT_CONNECT_ID",
];

// reach the task but never the cache key: they say where the build runs, not
// what it produces. NOW_BUILDER is what next's build reads for vercel mode
// (emails-preview).
const pass_through_env = [
  "VERCEL",
  "VERCEL_ENV",
  "NOW_BUILDER",
  "CI",
  "SANITY_READ_TOKEN",
];

// everything a deploy reads from a build. a cache hit restores exactly these,
// so a build that writes somewhere else must list it here.
const build_output = [
  "build/**",
  ".react-router/**",
  "dist/**",
  "generated/**",
  ".react-email/**",
  // `cf build` Build Output (platform, docs): `cf deploy` uploads it, so a
  // cache hit that dropped it would deploy nothing.
  ".cloudflare/output/**",
];

// every member extends tsconfig.base.json; package-scoped file tracking would
// not otherwise notice a change to it.
const base_tsconfig = {
  pattern: "tsconfig.base.json",
  base: "workspace",
} as const;

// `.env` files are read by the build and the tests; file tracking sees the
// ones the tool opens, this names the rest.
const env_files = [{ auto: true }, base_tsconfig, ".env", ".env.*"];

// every workspace dependency of the member, whichever dependency field names
// it.
const dependencies_build = {
  task: "task:build",
  // a mutable array: vite-plus's `from` type rejects a readonly tuple
  from: [
    "dependencies" as const,
    "devDependencies" as const,
    "peerDependencies" as const,
  ],
};

interface IBuild {
  command: string;
  // vars only this member reads; they join the key for this member alone.
  extra_env?: string[];
}

// depends on its dependencies' build.
export const build_task = ({ command, extra_env = [] }: IBuild) => ({
  command,
  dependsOn: [dependencies_build],
  cache: {
    env: [...build_env, ...extra_env],
    untrackedEnv: pass_through_env,
    input: env_files,
    output: build_output,
  },
});

interface ITest {
  command: string;
  // false runs the command every time, in the caller's full env. a run that
  // picks its own tests needs it: vite task's cache knows only the files the
  // last run opened, so a change to a file those tests never opened would
  // replay that pass without choosing tests again.
  cached?: boolean;
}

// both vars are declared in the committed apps/platform/.env.test and
// check_env gives the files precedence, so neither resolves from the shell.
// they are listed because the task env is filtered: anything reading
// process.env before check_env runs would see nothing rather than a stale value.
export const test_task = ({ command, cached = true }: ITest) => ({
  command,
  dependsOn: [dependencies_build],
  cache: cached && {
    env: ["VITE_BASE_URL", "APP_SESSION_SECRET"],
    untrackedEnv: pass_through_env,
    input: env_files,
  },
});

interface ITypecheck {
  command: string;
}

// paypal/chariot/crypto/stocks resolve their types from dist/, and ui builds
// its css. no output: tsc --noEmit writes nothing cacheable.
export const typecheck_task = ({ command }: ITypecheck) => ({
  command,
  dependsOn: [dependencies_build],
  cache: {
    untrackedEnv: pass_through_env,
    input: [{ auto: true }, base_tsconfig],
  },
});

// the `run` block of a member's vite.config.ts, spread into its `defineConfig`
// object. typed by vite-plus's own config, which knows the `run` key.
type Tasks = NonNullable<NonNullable<UserConfig["run"]>["tasks"]>;
export const define_tasks = (tasks: Tasks) => ({ run: { tasks } });

interface IScope {
  getStore(): unknown;
}

// true while `vp run` evaluates a vite.config.ts only to read its `run` block.
// vite-plus 1.10.0 runs that read inside an AsyncLocalStorage it shares on
// globalThis under the Symbol.for key below, with the store set to "metadata"
// (vite-plus/dist/load-user-config-*.js, raw-config-scope-*.js). the
// VP_RESOLVING_CONFIG_METADATA variable is set only around fmt, lint and
// resolveConfigFromFile, never this read, so it cannot be the test.
export const is_task_graph_read = () =>
  (
    (globalThis as Record<symbol, IScope | undefined>)[
      Symbol.for("vite-plus:raw-config-scope")
    ] as IScope | undefined
  )?.getStore() === "metadata";

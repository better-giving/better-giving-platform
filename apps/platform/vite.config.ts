import path from "node:path";
import { reactRouter } from "@react-router/dev/vite";
import { sentryReactRouter } from "@sentry/react-router";
import tailwind from "@tailwindcss/vite";
import { playwright } from "@vitest/browser-playwright";
import { configDefaults, defineConfig, type Plugin } from "vite-plus";
import { check_env } from "../../packages/core/config/check-env";
import { worker_mock } from "../../packages/core/config/node-tests";
import { scrub_ambient_credentials } from "../../packages/core/config/scrub-test-env";
import { uploads_sourcemaps } from "../../packages/core/lib/env";
import {
  build_task,
  define_tasks,
  is_task_graph_read,
  test_task,
  typecheck_task,
} from "../../vite.tasks.ts";
import { devtools_json } from "./plugins/devtools-json";
import { inline_binary } from "./plugins/inline-binary";
import { robots_headers } from "./plugins/robots-headers";
import { BUGSINK_URL } from "./utils/bugsink";
import { selects_tests, test_selection } from "./utils/test-selection";

// keep untracked work, artifact, and tool dirs out of vitest collection so
// stray tests never run silently.
const TEST_EXCLUDE = [
  ...configDefaults.exclude,
  ".agents/**",
  ".claude/**",
  ".cloudflare/**",
  ".ds-sync/**",
  ".react-router/**",
  ".vercel/**",
  ".vitest/**",
  ".vitest-attachments/**",
  ".wrangler/**",
  "__screenshots__/**",
  "archive/**",
  "backup/**",
  "build/**",
  "coverage/**",
  "dist/**",
  "ds-bundle/**",
  "notes/**",
  "results/**",
  "scratch/**",
];

export default defineConfig((config) => {
  // vitest sets VITEST in the process before this config is loaded.
  const is_test = !!process.env.VITEST;
  // `react-router typegen` loads this config too, and its ConfigEnv is
  // byte-identical to `react-router build`'s (command "build", mode
  // "production") — argv is the only thing that tells them apart. it can't be
  // spoofed by a deploy env the way an opt-out flag could.
  const is_typegen = process.argv.includes("typegen");
  // neither run needs real credentials, so the guard stands down for both.
  // typegen is the one that would otherwise break a clean checkout: it loads
  // this config at mode "production", and .env.production is gitignored, so ci
  // has no values for a run that only reads the route graph. vitest does find
  // values (.env.test is committed filler) — standing down just keeps the suite
  // from depending on the guard. dev hard-fails on any missing key and a
  // build on a missing client key, which is the guard's whole point. a build
  // checks only the client keys: the Worker's runtime secrets live on the
  // Worker, not in the build shell.
  // `vp run` also evaluates this function, to read the `run` block for its task
  // graph, in every member's shell and in ci with no .env at all; the guard
  // stands down for that read only (vite.tasks.ts says how it is told apart).
  // `cf build` and `cf dev` evaluate this function outside that read.
  const env = check_env(
    config.mode,
    !is_test && !is_typegen && !is_task_graph_read(),
    config.command === "build" ? "build" : "serve"
  );
  // check_env merges shell vars into env; copy and scrub for vitest so browser
  // define and project test.env never inherit ambient credentials.
  const test_env = is_test ? { ...env } : env;
  if (is_test) scrub_ambient_credentials(test_env);
  // vite base for content-hashed client assets: "/" locally, the durable
  // R2 asset origin on deployed stages (skew protection). MUST end
  // in "/" — vite concatenates `base + filename` for ssr-manifest module urls.
  // the fallback covers the runs that stood the guard down — neither typegen
  // nor vitest resolves an asset url, so neither needs a real base.
  const asset_base = env.ASSET_BASE_URL ?? "/";
  const rr7 = !is_test && reactRouter();
  // the predicate is shared with react-router.config.ts's buildEnd gate, which
  // is what uploads and deletes what this emits (`uploads_sourcemaps` states the pair).
  // the extra `!is_test` term is not a divergence from that gate: vitest never
  // builds, so buildEnd never runs there at all.
  const sentry_upload = !is_test && uploads_sourcemaps(env);
  const sentry =
    sentry_upload &&
    sentryReactRouter(
      {
        sentryUrl: BUGSINK_URL,
        // bugsink has no organizations; its docs prescribe this literal slug.
        org: "bugsinkhasnoorgs",
        project: env.SENTRY_PROJECT,
        authToken: env.SENTRY_AUTH_TOKEN,
        // bugsink has no release endpoints at all — it infers releases from the
        // identifier on incoming events. `deploy` in particular must stay set:
        // left unset, the plugin may turn it on by itself on a CI host it
        // recognizes, and that call is fatal to the build.
        // `inject` stays on (its default) to put the identifier in the bundle.
        release: {
          // the runtime release is the first 8 characters
          // (cloudflare.config.ts), so the maps must carry the same name
          name: env.WORKERS_CI_COMMIT_SHA?.trim().slice(0, 8),
          create: false,
          finalize: false,
          deploy: false,
        },
        // sourcemaps.filesToDeleteAfterUpload is set by client_map_cleanup below
      },
      config
    );
  // pinned rather than left to the sdk: 10.53.1 deletes
  // `<buildDirectory>/**/*.map` when filesToDeleteAfterUpload is unset, while
  // its published type says `@default []` and its source-map plugin's
  // docstring says an explicitly-set `sourcemap` opts out of deletion. a
  // `todo(v11)` sits over that path. client maps only: a map that survives in
  // the Worker's assets folder is served from the public assets, while the
  // server bundle's stay for `cf deploy` to upload (the ssr environment's
  // build.sourcemap below) and are never served. the client folder is the
  // cloudflare plugin's client outDir, resolved the way react-router.config.ts
  // resolves it, so the glob follows the folder wherever the plugin moves it.
  // set on the resolved config because that is the object buildEnd reads:
  // vite's config merge copies sentry's options, so the object passed to
  // sentryReactRouter never sees a later write.
  const client_map_cleanup: Plugin | false = sentry_upload && {
    name: "sentry-client-map-cleanup",
    apply: "build",
    configResolved(resolved) {
      const client_dir = path.resolve(
        resolved.root,
        resolved.environments.client.build.outDir
      );
      const { sentryConfig } = resolved as typeof resolved & {
        sentryConfig?: {
          sourcemaps?: { filesToDeleteAfterUpload?: string | string[] };
        };
      };
      if (!sentryConfig) {
        throw new Error(
          "[vite.config] sentryConfig missing from the resolved config: client source maps would ship public"
        );
      }
      sentryConfig.sourcemaps = {
        ...sentryConfig.sourcemaps,
        filesToDeleteAfterUpload: [`${client_dir}/**/*.map`],
      };
    },
  };
  // imported lazily, so vitest and typegen never load workerd. it runs the
  // server build in workerd as the `ssr` environment react-router builds into,
  // entry `worker.entrypoint` in cloudflare.config.ts.
  const cf =
    !is_test &&
    !is_typegen &&
    import("@cloudflare/vite-plugin").then(({ cloudflare }) =>
      cloudflare({ viteEnvironment: { name: "ssr" } })
    );
  const static_robots_headers =
    !is_test &&
    !is_typegen &&
    config.command === "build" &&
    import("../../packages/core/config/stages").then(({ stage }) =>
      robots_headers(
        "ROBOTS_NOINDEX" in stage.vars && stage.vars.ROBOTS_NOINDEX === "on"
      )
    );
  const plugins = [
    devtools_json(),
    inline_binary(),
    cf,
    static_robots_headers,
    rr7,
    tailwind(),
    sentry,
    client_map_cleanup,
    is_test && selects_tests() && test_selection(),
  ];
  return {
    base: asset_base,
    // client emission rides the same flag — an emitted client map is deleted by
    // the upload (`uploads_sourcemaps` states the pair) and by nothing else, so with no
    // upload none is emitted.
    build: {
      outDir: "build",
      target: "es2022",
      sourcemap: sentry_upload && "hidden",
    },
    // the server is its own environment and always emits: `build.sourcemap`
    // outranks the cloudflare plugin's default (the `false` above would switch
    // the server's off), and the server bundle is never served.
    ...(is_test
      ? {}
      : { environments: { ssr: { build: { sourcemap: true } } } }),
    // `emails` exports raw .tsx (no build step); bundle it into the ssr build so
    // node never tries to import untranspiled tsx at runtime (api/auth email paths).
    ssr: { noExternal: ["emails"] },
    server: { port: 4200, strictPort: true, allowedHosts: [".ngrok-free.app"] },
    resolve: {
      tsconfigPaths: true,
      // workerd's module is not installable under node: vitest gets an empty
      // `env`, and tests hand a binding to the code that takes one
      alias: is_test ? worker_mock : undefined,
    },
    plugins,
    ...define_tasks({
      "task:build": build_task({
        command: "cf build",
        // platform alone reads these. the commit sha (sentry release name,
        // sourcemap upload gate) in the shared list would miss the cache for
        // every member on each commit.
        extra_env: [
          "SLACK_BOT_TOKEN",
          // the r2 asset upload (utils/upload-client-assets.ts)
          "ASSETS_S3_ENDPOINT",
          "ASSETS_S3_BUCKET",
          "ASSETS_S3_ACCESS_KEY_ID",
          "ASSETS_S3_SECRET_ACCESS_KEY",
          // which stage cloudflare.config.ts builds the worker for:
          // "production", "test", and "staging" (or unset/empty) pick their
          // stages; any other value throws at build time. a build for one must
          // never serve a cache hit for another.
          "CLOUDFLARE_ENV",
          // A preview omits scheduled triggers and the live consumer.
          "CF_PREVIEW",
          // workers builds' commit sha: cloudflare.config.ts declares its first
          // 8 characters as the worker's RELEASE, and the sourcemap upload above
          // names its release and gates on it. keyed, not passed through,
          // because the build output differs per commit, and a cache hit from
          // another commit would carry that commit's release.
          "WORKERS_CI_COMMIT_SHA",
          // the rest of `SERVER_KEYS` the shared list does not
          // carry: check_env reads them at build, and a filtered env would
          // hand the guard none of a shell's values for them.
          "STRIPE_CONNECT_CLIENT_ID",
          "STRIPE_CONNECT_WEBHOOK_SECRET",
          "ALCHEMY_SIGNING_KEY_ETH_MAINNET",
          "ALCHEMY_SIGNING_KEY_BNB_MAINNET",
          "OWED_DEDUCTIONS",
          "CONNECTOR_RETURN_URL",
          "CONNECTOR_ORIGINS",
          "HOSTING_URL",
          "HOSTING_TOKEN",
          "HOSTED_SITE_ORIGIN_OVERRIDES",
          "EMAIL_SENDER_NAME",
          "EMAIL_OPTIONAL",
          "EMAIL_SKIP_RESERVED",
          "STAFF_ACTIVITY_EMAILS",
          "STAFF_GRANTS_EMAILS",
          "STAFF_INBOX_EMAILS",
          "STAFF_SUBJECT_PREFIX",
          "HUBSPOT_OPTIONAL",
          "SLACK_OPTIONAL",
          "AUTH_RATE_LIMIT",
          "ANVIL_TEST_MODE",
          "ANVIL_FSA_2026_TEMPLATE_ID",
          "COOKIE_CONSENT",
          "ROBOTS_NOINDEX",
          "NOWPAYMENTS_SIMULATE",
          "PAYPAL_SDK_ENV",
          "PAYPAL_WEB_URL",
          "SITE_DOMAIN",
          "DASH_BYPASS_KEY",
          "TURNSTILE_SITE_KEY",
          "TURNSTILE_SECRET_KEY",
          "UPLOADS_PUBLIC_URL",
          "NONPROFITS_API_KEY",
          "AGENT_DONATION_TOKEN",
          "REQUIRED_KEYS",
        ],
      }),
      "task:test": test_task({
        command: "vp test run --bail 1",
        cached: !selects_tests(),
      }),
      "task:typecheck": typecheck_task({
        command: "react-router typegen && tsc --noEmit",
      }),
    }),
    test: {
      // two projects, split by extension, not by directory: `.test.tsx` goes
      // to `browser` (renders through vitest-browser-react), `.test.ts` goes to
      // `node` (pglite-in-wasm db tests, route actions —
      // nothing that touches the DOM). the `*.node.test.ts` suffix selects a
      // project only under `jobs/`, whose include names it; under `src/` the
      // `.ts` extension already picks `node`, so the suffix there is a leftover
      // of the earlier split.
      projects: [
        {
          // inherit this file's vite config (plugins, resolve, base).
          extends: true,
          // chromium has no node:async_hooks, and route modules load here with
          // their server imports (db-pool.ts builds a store on import)
          resolve: {
            alias: {
              "node:async_hooks": new URL(
                "./src/__tests__/mocks/async-hooks.ts",
                import.meta.url
              ).pathname,
            },
          },
          // server modules read `process.env.X` at module scope because they
          // also run on node, and vitest defines each `test.env` key only as
          // `import.meta.env.X`. defining the other spelling makes the value a
          // literal, so nothing depends on when a `process` object appears
          // relative to an esm-hoisted import graph.
          // NODE_ENV is vite's own define. `test_env` still carries non-scrubbed shell
          // vars, and esbuild rejects a define key it can't parse as an
          // identifier chain (`npm_config_@scope:registry` and the like).
          // scoped to this project — never inlined into the app build.
          define: {
            // catch-all under the per-key entries. which keys the set below
            // covers depends on the ambient environment, so it differs between
            // a laptop and ci; an unmatched `process.env.X` would survive to
            // runtime and throw `ReferenceError: process is not defined` in
            // chromium, naming `process` rather than the key. vite sets this
            // same define itself, but not here — vitest turns on
            // `keepProcessEnv`, which drops vite's whole `process.env` group.
            // the longest matching key wins regardless of insertion order, so
            // the per-key entries still take precedence over this one.
            "process.env": "{}",
            ...Object.fromEntries(
              Object.entries(test_env)
                .filter(
                  ([k]) => k !== "NODE_ENV" && /^[A-Za-z_$][\w$]*$/.test(k)
                )
                .map(([k, v]) => [`process.env.${k}`, JSON.stringify(v)])
            ),
          },
          test: {
            name: "browser",
            setupFiles: [
              "./src/setup-tests-browser.ts",
              "./src/__tests__/mocks/payment.tsx",
            ],
            browser: {
              enabled: true,
              provider: playwright(),
              headless: true,
              screenshotFailures: false,
              instances: [{ browser: "chromium" }],
              // v5 default is exact string matching; the suite was written against
              // v4 substring matching (~1.4k string locators) and keeps it.
              locators: { exact: false },
            },
            // vitest's browser api server defaults to a fixed port (63315) with
            // strictPort effectively on, so two browser-mode vitest processes
            // (this one + packages/ui, running concurrently under vp) crash
            // one of them with "Port 63315 is already in use" instead of falling
            // back — reported upstream as a silent "no tests" run, not a visible
            // crash. explicit strictPort:false restores vite's normal
            // try-next-port behavior. every browser-mode package needs this.
            api: { strictPort: false },
            env: test_env,
            globals: true,
            include: ["**/*.test.tsx"],
            exclude: [...TEST_EXCLUDE, "jobs/**"],
            testTimeout: 15_000,
            fileParallelism: false,
          },
        },
        {
          extends: true,
          test: {
            name: "node",
            environment: "node",
            // scrubs ambient credentials on process.env and polyfills
            // PageTransitionEvent (no DOM in node).
            setupFiles: ["./src/setup-tests-node.ts"],
            // jobs/ is server-side and excluded from the browser project, so
            // this is the only project that can carry a test for it.
            include: [
              "src/**/*.test.ts",
              "workers/**/*.test.ts",
              "jobs/**/*.node.test.ts",
            ],
            exclude: TEST_EXCLUDE,
            // same env as browser, so `import.meta.env.X` resolves here too —
            // this project has no vite `define` block of its own.
            env: test_env,
            globals: true,
            // pglite boot exceeds the 5s default.
            testTimeout: 15_000,
          },
        },
      ],
      // spies-only: leaves module-scope `vi.fn().mockResolvedValue(...)`
      // implementations intact across tests (mockReset would null them out).
      restoreMocks: true,
      coverage: {
        provider: "v8",
        reporter: ["text"],
        // .tsx only — testing-library tests target rendered UI, not pure logic
        include: ["src/**/*.tsx"],
        exclude: [
          // test infra
          "src/**/*.test.{ts,tsx}",
          "src/__tests__/**",
          "src/setup-tests-browser.ts",

          // landing pages
          "src/routes/_landing/**",
          "src/routes/_landing.*/**",

          // marketing / informational
          // about-us is excluded file-by-file: donate.tsx carries a live
          // donation mount and route.tsx a loader (base_url from the request
          // origin) — both are covered; the rest is static copy
          "src/routes/_app.about-us/manifesto.tsx",
          "src/routes/_app.about-us/values.tsx",
          "src/routes/_app.about-us/volunteer.tsx",
          "src/routes/_app.about-us/underdog-letter.tsx",
          "src/routes/_app.nonprofit/**",
          "src/routes/_app.donor/**",
          "src/routes/_app.blog/**",
          "src/routes/_app.blog_.$slug/**",
          "src/routes/_app.donation-calculator/**",
          "src/routes/_app.resources/**",
          "src/routes/_app.wp-plugin/**",
          "src/routes/_app.zapier-integration/**",
          "src/routes/referral-program/**",
          "src/routes/see-what-youre-losing/**",
          "src/routes/simplify-fundraising-maximize-impact/**",
          "src/routes/simplify-fundraising-maximize-impacts/**",
          "src/routes/the-smart-move-to-make-for-accepting-crypto-donations/**",
          "src/routes/unlock-us-donations/**",
          "src/routes/nonprofits.$slug/**",

          // legal / policy
          "src/routes/_app.privacy-policy/**",
          "src/routes/_app.security-policy/**",
          "src/routes/_app.terms-of-use/**",
          "src/routes/_app.terms-of-use-npo/**",
          "src/routes/_app.terms-of-use-npo-2024/**",
          "src/routes/_app.terms-of-use-npo-2026-10/**",
          "src/routes/_app.terms-of-use-npo-2027-01-04/**",
          "src/routes/_app.terms-of-use-2026-10/**",
          "src/routes/_app.terms-of-use-referrals/**",
          "src/routes/_app.terms-of-use-sms/**",

          // static display components (no logic)
          // footer is excluded file-by-file: footer.tsx and newsletter-form.tsx
          // carry state/branching and are covered; the rest is static markup
          "src/components/footer/index.ts",
          "src/components/footer/socials.tsx",
          "src/components/header/**",
          "src/components/video/**",
          "src/components/referrals/**",

          // scripts — one-off migrations/utilities
          "src/scripts/**",

          // types & constants — no logic
          "src/types/**",
          "src/constants/**",

          // content & assets
          "src/content/**",
          "src/assets/**",

          // root entry/config files
          "src/root.tsx",
          "src/root-layout.tsx",
          "src/root-loader.ts",
          "src/root-action.ts",
          "src/routes.ts",
        ],
      },
    },
  };
});

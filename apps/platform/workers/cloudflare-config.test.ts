import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, describe, expect, test, vi } from "vitest";

// the config imports the worker entry for its build; the entry's own graph is
// not what is under test
vi.mock("./app.ts", () => ({ default: {} }));

interface IBinding {
  type: string;
  name?: string;
  value?: unknown;
  namespace?: string;
  simple?: { limit: number; period: number };
}
interface IConfig {
  worker: {
    name: string;
    compatibilityDate?: string;
    triggers?: {
      type?: string;
      schedule?: string;
      name?: string;
      deadLetterQueue?: string;
      maxConcurrency?: number;
      maxRetries?: number;
      maxBatchSize?: number;
    }[];
    compatibilityFlags?: string[];
    observability?: {
      enabled?: boolean;
      redactQueryString?: boolean;
      logs?: { enabled?: boolean };
      traces?: { enabled?: boolean };
    };
    limits?: { cpuMs?: number };
    env: Record<string, IBinding>;
    exports?: Record<string, { type?: string; storage?: string }>;
  };
}

// the stage is picked by CLOUDFLARE_ENV when the config is evaluated, and a
// preview by the isPreview context or the CF_PREVIEW=1 build var. the whole
// returned config, not just its worker: it is what a build writes out
const import_config = async (is_preview = false): Promise<IConfig> => {
  vi.resetModules();
  const mod = (await import("../cloudflare.config.ts")) as {
    default: (ctx: { isPreview: boolean; mode?: string }) => IConfig;
  };
  return mod.default({ isPreview: is_preview });
};
const load_config = async (
  stage?: string,
  is_preview = false,
  cf_preview = false
): Promise<IConfig> => {
  vi.stubEnv("CLOUDFLARE_ENV", stage ?? "");
  vi.stubEnv("CF_PREVIEW", cf_preview ? "1" : "");
  return import_config(is_preview);
};

// the config as a build writes it out: `entrypoint` is the worker module
// itself, which a build bundles rather than serializes
const serialized = (config: IConfig) => {
  const { entrypoint: _entrypoint, ...worker } =
    config.worker as IConfig["worker"] & {
      entrypoint?: unknown;
    };
  return JSON.stringify({ ...config, worker });
};
const load = async (stage?: string): Promise<IConfig["worker"]> =>
  (await load_config(stage)).worker;

// every name the config's evaluation reads from process.env, imports included
const env_reads = async (stage?: string): Promise<string[]> => {
  // stubbed first: vitest's stub cannot define a variable on the proxy below
  vi.stubEnv("CLOUDFLARE_ENV", stage ?? "");
  const real = process.env;
  const reads = new Set<string>();
  process.env = new Proxy(real, {
    get(target, key, receiver) {
      if (typeof key === "string") reads.add(key);
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      if (typeof key === "string") reads.add(key);
      return Reflect.has(target, key);
    },
  });
  try {
    await import_config();
  } finally {
    process.env = real;
  }
  return [...reads].sort();
};

const of_type = (w: IConfig["worker"], type: string) =>
  Object.entries(w.env)
    .filter(([, b]) => b.type === type)
    .map(([k]) => k)
    .sort();
const texts = (w: IConfig["worker"]) =>
  Object.fromEntries(
    Object.entries(w.env)
      .filter(([, b]) => b.type === "text")
      .map(([k, b]) => [k, b.value])
  );
const crons_of = (w: IConfig["worker"]) =>
  (w.triggers ?? [])
    .filter((t) => t.type === "scheduled")
    .map((t) => t.schedule)
    .sort();
const consumers_of = (w: IConfig["worker"]) =>
  (w.triggers ?? []).filter((t) => t.type === "queue");
const bucket = (w: IConfig["worker"], binding: string) => w.env[binding]?.name;

afterEach(() => vi.unstubAllEnvs());

describe("cloudflare.config.ts stages", () => {
  test("a bare build is the staging worker", async () => {
    const staging = await load();
    expect(staging.name).toBe("bg-platform-staging");
    expect(texts(staging).STAGE).toBe("staging");
    expect((await load("preview")).name).toBe("bg-platform-staging");
    const production = await load("production");
    expect(production.name).toBe("better-giving-platform");
    expect(texts(production).STAGE).toBe("production");
  });

  // a preview upload rejects `triggers`, and is uploaded under the real
  // worker's name; every binding stays the one its stage resolves to. both
  // marks count: the config's own isPreview, and the CF_PREVIEW=1 build var
  // Workers Builds sets, because the Build Output `cf previews deploy`
  // uploads is built with isPreview false
  test("a preview carries no crons, takes the real worker's name and keeps its stage's bindings", async () => {
    const staging = [
      (await load_config(undefined, true)).worker,
      (await load_config(undefined, false, true)).worker,
    ];
    for (const w of staging) {
      expect(w).not.toHaveProperty("triggers");
      expect(w.name).toBe("better-giving-platform");
      expect(texts(w).STAGE).toBe("staging");
      expect(w.env.HYPERDRIVE).toMatchObject({
        id: "2cf3ba18b52e4d5c8aeda999b63ffbac",
      });
      expect(bucket(w, "UPLOADS_BUCKET")).toBe(
        "bg-platform-blob-public-staging"
      );
    }
    const production = [
      (await load_config("production", true)).worker,
      (await load_config("production", false, true)).worker,
    ];
    for (const w of production) {
      expect(w).not.toHaveProperty("triggers");
      expect(w.name).toBe("better-giving-platform");
    }
    const test_stage = [
      (await load_config("test", true)).worker,
      (await load_config("test", false, true)).worker,
    ];
    for (const w of test_stage) {
      expect(w).not.toHaveProperty("triggers");
      expect(w.name).toBe("better-giving-platform");
      expect(texts(w).STAGE).toBe("test");
      expect(w.env.HYPERDRIVE).toMatchObject({
        id: "86438f0fa90d4cca9bc77fa1b13e8f68",
      });
      expect(bucket(w, "UPLOADS_BUCKET")).toBe("bg-platform-blob-public-test");
    }
  });

  // `cf deploy` turns both addresses on when the config leaves them out
  test("the test stage answers only on its own domain, and the other stages leave that setting out", async () => {
    expect(await load("test")).toMatchObject({
      workersDev: false,
      previewUrls: false,
    });
    const untouched = [
      await load(),
      await load("production"),
      (await load_config(undefined, true)).worker,
      (await load_config(undefined, false, true)).worker,
      (await load_config("production", true)).worker,
      (await load_config("production", false, true)).worker,
      (await load_config("test", true)).worker,
      (await load_config("test", false, true)).worker,
    ];
    for (const w of untouched) {
      expect(w).not.toHaveProperty("workersDev");
      expect(w).not.toHaveProperty("previewUrls");
    }
  });

  test("logs and traces are on across stages and previews, and the compatibility flags hold", async () => {
    const preview = (await load_config(undefined, true)).worker;
    for (const w of [
      await load(),
      await load("production"),
      await load("test"),
      preview,
    ]) {
      expect(w.observability?.enabled).toBe(true);
      expect(w.observability?.logs?.enabled).toBe(true);
      expect(w.observability?.traces?.enabled).toBe(true);
      expect(w.limits?.cpuMs).toBe(300000);
      expect(w.compatibilityFlags).toEqual([
        "nodejs_compat",
        "fetch_redirect_error",
      ]);
    }
  });

  test("production and staging register their expected scheduled cron triggers", async () => {
    const { HANDOFF, PARTNER_CRON } = await import("./cron-plan");
    const prod = await load("production");
    const staging = await load();
    const schedules = [
      "30 2 * * *",
      "*/15 * * * *",
      "0 0 */3 * *",
      "0 0 1 * *",
      "0 */6 * * *",
      "0 6 * * *",
      "0 0 * * *",
      "0 3 * * *",
    ];
    for (const w of [prod, staging]) {
      expect(w.compatibilityDate).toBe("2026-12-01");
    }
    expect(crons_of(prod)).toEqual(schedules.sort());
    expect(crons_of(prod)).toEqual(Object.keys(HANDOFF).sort());
    expect(crons_of(staging)).toEqual([...schedules, PARTNER_CRON].sort());
  });

  // @cloudflare/vite-plugin puts every file cloudflare.config.ts imports into
  // Vite's server.fs.deny, breaking local dev for shared app/worker modules.
  // only the cf-worker entrypoint (intercepted without loading) is allowed.
  test("cloudflare.config.ts imports no local files beyond the cf-worker entrypoint", () => {
    const src = readFileSync(
      new URL("../cloudflare.config.ts", import.meta.url),
      "utf8"
    );
    const sf = ts.createSourceFile(
      "cloudflare.config.ts",
      src,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    );
    const is_local = (spec: string) => /^(?:\.|\/|[#$@]\/)/.test(spec);
    const refs: { specifier: string; cf_worker: boolean }[] = [];
    const visit = (node: ts.Node) => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const specifier = node.moduleSpecifier.text;
        if (is_local(specifier)) {
          const cf_worker =
            ts.isImportDeclaration(node) &&
            Boolean(
              node.attributes?.elements.some(
                (el) =>
                  el.name.text === "type" &&
                  ts.isStringLiteral(el.value) &&
                  el.value.text === "cf-worker"
              )
            );
          refs.push({ specifier, cf_worker });
        }
      } else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) &&
            node.expression.text === "require"))
      ) {
        const arg = node.arguments[0];
        if (arg && ts.isStringLiteralLike(arg) && is_local(arg.text)) {
          refs.push({ specifier: arg.text, cf_worker: false });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(refs).toEqual([{ specifier: "./workers/app.ts", cf_worker: true }]);
  });

  // finnhub's api key rides `?token=`, openexchange rides `?app_id=`, and
  // magic-link, password-reset and photo-upload urls carry tokens in query params
  test("query strings, which carry api keys and tokens, stay out of logged and traced urls", async () => {
    const preview = (await load_config(undefined, true)).worker;
    for (const w of [
      await load(),
      await load("production"),
      await load("test"),
      preview,
    ]) {
      expect(w.observability?.redactQueryString).toBe(true);
    }
  });

  // cf has no worker field for it: server maps are the ssr environment's
  // build.sourcemap, which the deploy uploads
  test("the ssr build emits server source maps", () => {
    const vite = readFileSync(
      new URL("../vite.config.ts", import.meta.url),
      "utf8"
    );
    expect(vite).toMatch(/ssr:\s*\{\s*build:\s*\{\s*sourcemap:\s*true/);
  });

  // a deploy replaces the worker's text vars with exactly what is declared
  test("only the expected settings differ by stage in the list of text vars", async () => {
    const staging = Object.keys(texts(await load())).sort();
    const production = Object.keys(texts(await load("production"))).sort();
    expect(staging.filter((k) => !production.includes(k))).toEqual([
      "ANVIL_TEST_MODE",
      "EMAIL_OPTIONAL",
      "HOSTED_SITE_ORIGIN_OVERRIDES",
      "HUBSPOT_OPTIONAL",
      "NOWPAYMENTS_SIMULATE",
      "SLACK_OPTIONAL",
    ]);
    expect(production.filter((k) => !staging.includes(k))).toEqual([
      "COOKIE_CONSENT",
      "OWED_DEDUCTIONS",
      "REQUIRED_KEYS",
      "SENTRY_DSN",
    ]);
  });

  test("staging declares demo override, test flags, and staging email sender", async () => {
    const vars = texts(await load());
    expect(vars).toMatchObject({
      ANVIL_TEST_MODE: "on",
      CONNECTOR_RETURN_URL: "https://app.connect.better.giving/connect/return",
      EMAIL_OPTIONAL: "on",
      EMAIL_SENDER_NAME: "Better Giving 🧪",
      HOSTED_SITE_ORIGIN_OVERRIDES: "demo=https://bg-standalone-demo.fly.dev",
      HUBSPOT_OPTIONAL: "on",
      NOWPAYMENTS_SIMULATE: "on",
      PAYPAL_SDK_ENV: "sandbox",
      PAYPAL_WEB_URL: "https://www.sandbox.paypal.com",
      SLACK_OPTIONAL: "on",
    });
  });

  test("production declares connector return URL, cookie consent, owed deductions, error reporting, and live sender", async () => {
    const vars = texts(await load("production"));
    expect(vars).toMatchObject({
      CONNECTOR_RETURN_URL: "https://app.connect.better.giving/connect/return",
      COOKIE_CONSENT: "on",
      EMAIL_SENDER_NAME: "Better Giving 😇",
      OWED_DEDUCTIONS: "on",
      PAYPAL_SDK_ENV: "production",
      PAYPAL_WEB_URL: "https://www.paypal.com",
      SENTRY_DSN:
        "https://ead2ababab4f46419de70f8fbe9911c0@bugsink-justin.fly.dev/1",
    });
  });

  test("production requires Slack, SMTP and HubSpot credentials", async () => {
    const declared = String(texts(await load("production")).REQUIRED_KEYS)
      .split(",")
      .map((k) => k.trim())
      .sort();
    expect(declared).toEqual([
      "HUBSPOT_ACCESS_TOKEN",
      "SLACK_BOT_TOKEN",
      "SMTP_PASSWORD",
    ]);
  });

  test("no text var is empty or a placeholder", async () => {
    for (const w of [
      await load(),
      await load("production"),
      await load("test"),
    ]) {
      for (const [key, value] of Object.entries(texts(w))) {
        expect(value, key).toEqual(expect.any(String));
        expect(value, key).not.toBe("");
        expect(value, key).not.toBe("placeholder");
      }
    }
  });

  test("production holds no sandbox or staging host in any value", async () => {
    const production = await load("production");
    for (const [key, value] of Object.entries(texts(production))) {
      expect(String(value), key).not.toMatch(
        /sandbox|staging|better-giving\.dev/i
      );
    }
    expect(texts(production)).toMatchObject({
      BASE_URL: "https://better.giving",
      SITE_DOMAIN: "better.giving",
      PAYPAL_API_URL: "https://api-m.paypal.com",
      WISE_API_URL: "https://api.wise.com",
      NOWPAYMENTS_API_URL: "https://api.nowpayments.io/v1",
    });
  });

  test("staging declares better-giving.dev as BASE_URL and SITE_DOMAIN", async () => {
    expect(texts(await load())).toMatchObject({
      BASE_URL: "https://better-giving.dev",
      SITE_DOMAIN: "better-giving.dev",
    });
  });

  // the build-only keys are read from the shell, never by the worker
  test("every server key that is neither a secret, optional nor build-only is declared on every stage", async () => {
    const { SERVER_KEYS, OPTIONAL_KEYS } = await import("../lib/env");
    const staging = await load();
    const production = await load("production");
    const test_stage = await load("test");
    const secret = new Set([
      ...of_type(staging, "secret"),
      ...of_type(production, "secret"),
    ]);
    const build_only = (k: string) =>
      /^(ASSET_BASE_URL|ASSETS_S3_|SENTRY_AUTH_TOKEN|SENTRY_PROJECT)/.test(k);
    const needed = SERVER_KEYS.filter(
      (k) =>
        !secret.has(k) &&
        !build_only(k) &&
        !(OPTIONAL_KEYS as readonly string[]).includes(k)
    );
    expect(needed.length).toBeGreaterThan(10);
    for (const w of [staging, production, test_stage]) {
      for (const k of needed) expect(texts(w), k).toHaveProperty(k);
    }
  });

  test("the paypal plan vars are json objects keyed by currency", async () => {
    for (const w of [await load(), await load("production")]) {
      const t = texts(w);
      for (const k of ["WEEKLY", "MONTHLY", "ANNUAL"]) {
        const plans = JSON.parse(String(t[`PAYPAL_PLANS_${k}`]));
        expect(Object.keys(plans)).toHaveLength(23);
        expect(plans.USD).toMatch(/^P-/);
      }
    }
  });

  test("RELEASE is the first 8 characters of the build's commit, and absent without one", async () => {
    vi.stubEnv("WORKERS_CI_COMMIT_SHA", "1fd4c756123456789012345678901234");
    expect(texts(await load()).RELEASE).toBe("1fd4c756");
    expect(texts(await load("production")).RELEASE).toBe("1fd4c756");
    vi.stubEnv("WORKERS_CI_COMMIT_SHA", "");
    expect(texts(await load())).not.toHaveProperty("RELEASE");
  });

  // a stage declares a secret only when its worker holds it
  test("the secrets each stage holds beyond the shared ones", async () => {
    const staging = of_type(await load(), "secret");
    const production = of_type(await load("production"), "secret");
    expect(staging).toHaveLength(22);
    expect(production).toHaveLength(29);
    expect(staging).toContain("TURNSTILE_SECRET_KEY");
    expect(production).toContain("TURNSTILE_SECRET_KEY");
    expect(texts(await load()).TURNSTILE_SITE_KEY).toBe(
      "0x4AAAAAAGmL8kyiJ5jSFbFz"
    );
    expect(texts(await load("production")).TURNSTILE_SITE_KEY).toBe(
      "0x4AAAAAAGmL8kyiJ5jSFbFz"
    );
    expect(staging).toContain("DATABASE_URL_UNPOOLED");
    expect(production).not.toContain("DATABASE_URL_UNPOOLED");
    for (const k of [
      "SLACK_BOT_TOKEN",
      "SMTP_PASSWORD",
      "HUBSPOT_ACCESS_TOKEN",
    ]) {
      expect(production).toContain(k);
      expect(staging).not.toContain(k);
    }
  });

  test("each stage binds Cloudflare AI and declares its own AI_GATEWAY_ID", async () => {
    const staging = await load();
    const production = await load("production");
    const test_stage = await load("test");
    expect(of_type(staging, "ai")).toEqual(["AI"]);
    expect(of_type(production, "ai")).toEqual(["AI"]);
    expect(of_type(test_stage, "ai")).toEqual(["AI"]);
    expect(texts(staging).AI_GATEWAY_ID).toBe("bg-platform-staging");
    expect(texts(production).AI_GATEWAY_ID).toBe("better-giving-platform");
    expect(texts(test_stage).AI_GATEWAY_ID).toBe("bg-platform-test");
  });

  // literals, not the config's own SECRETS list: a name dropped from it must
  // fail here. a worker missing one boots and fails at the first request that
  // reads it
  test("production and staging each bind every secret the server cannot run without", async () => {
    const must_never_drop = [
      "APP_API_ENCRYPTION_KEY",
      "APP_COOKIE_SECRET",
      "APP_SESSION_SECRET",
      "DATABASE_URL",
      "NOWPAYMENTS_IPN_SECRET",
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
      "TURNSTILE_SECRET_KEY",
      "WISE_API_TOKEN",
    ];
    for (const w of [await load(), await load("production")]) {
      expect(of_type(w, "secret")).toEqual(
        expect.arrayContaining(must_never_drop)
      );
    }
  });

  // the table's pairs and the config's bindings are two lists: this holds them
  // together, and holds the stages' namespace ids apart, so counts never mix
  test("rate limit bindings cover every rule's limit and period, with ids no stage shares", async () => {
    const { RULES, limiter_name } = await import("./rate-limit");
    const ids = (w: IConfig["worker"]) =>
      of_type(w, "rate-limit").map((k) => (w.env[k] as IBinding).namespace);
    const staging = await load();
    const production = await load("production");
    const test_stage = await load("test");
    for (const w of [staging, production, test_stage]) {
      for (const rule of RULES.filter((r) => r.period !== 300)) {
        const b = w.env[limiter_name(rule)];
        expect(b?.type, limiter_name(rule)).toBe("rate-limit");
        expect(b?.simple).toEqual({ limit: rule.limit, period: rule.period });
      }
      expect(new Set(ids(w)).size).toBe(ids(w).length);
    }
    const shared = ids(staging).filter((id) => ids(production).includes(id));
    expect(shared).toEqual([]);
    const all_ids = [...ids(staging), ...ids(production), ...ids(test_stage)];
    expect(new Set(all_ids).size).toBe(all_ids.length);
  });

  test("the shared-window Durable Object is a sqlite class on every stage", async () => {
    for (const w of [
      await load(),
      await load("production"),
      await load("test"),
    ]) {
      expect(w.exports?.RateLimitWindow).toMatchObject({
        type: "durable-object",
        storage: "sqlite",
      });
      expect(of_type(w, "secret")).toContain("DASH_BYPASS_KEY");
    }
  });

  test("production restates the bucket and email bindings staging has", async () => {
    const staging = await load();
    const production = await load("production");
    const test_stage = await load("test");
    for (const w of [staging, production, test_stage]) {
      expect(of_type(w, "r2")).toEqual(["DOCS_BUCKET", "UPLOADS_BUCKET"]);
      expect(of_type(w, "send-email")).toEqual(["EMAIL"]);
    }
  });

  // the db opens on this binding on every stage and fails without it
  // (.server/pg/db-pool.ts), so every stage declares it, each with its own config
  test("every stage binds HYPERDRIVE, each with its own config id", async () => {
    const staging = await load();
    const production = await load("production");
    const test_stage = await load("test");
    expect(of_type(staging, "hyperdrive")).toEqual(["HYPERDRIVE"]);
    expect(of_type(production, "hyperdrive")).toEqual(["HYPERDRIVE"]);
    expect(of_type(test_stage, "hyperdrive")).toEqual(["HYPERDRIVE"]);
    expect(staging.env.HYPERDRIVE).toMatchObject({
      id: "2cf3ba18b52e4d5c8aeda999b63ffbac",
    });
    expect(production.env.HYPERDRIVE).toMatchObject({
      id: "c016e85fa44e49d1bffac9e77c05e3c5",
    });
    expect(test_stage.env.HYPERDRIVE).toMatchObject({
      id: "86438f0fa90d4cca9bc77fa1b13e8f68",
    });
  });

  // what the config returns is what a build writes to worker.config.json, so no
  // database url may be in it, whichever variable a developer exported it in.
  // the shape is what is held, not a list of names: the sentinel's distinctive
  // host and any postgres scheme, in any case, appear nowhere in the whole
  // returned config, and the binding carries nothing but its id (`cf dev` takes
  // its local url from CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE,
  // outside the config). the made-up name only catches a config that copies the
  // whole environment; the test after this one is what catches a read of any
  // variable by name
  test("no database url reaches the built config, and the HYPERDRIVE binding carries only its id", async () => {
    const sentinel =
      "postgres://sentinel-not-a-secret@sentinel.example.invalid/db";
    for (const name of [
      "DATABASE_URL",
      "DATABASE_URL_UNPOOLED",
      "HYPERDRIVE_LOCAL_URL",
      "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE",
      "SOME_FUTURE_DATABASE_URL",
    ]) {
      vi.stubEnv(name, sentinel);
    }
    for (const stage of [undefined, "production", "test"]) {
      const config = await load_config(stage);
      const out = serialized(config);
      expect(out).not.toMatch(/postgres(ql)?:\/\//i);
      expect(out).not.toContain("sentinel-not-a-secret");
      expect(out).not.toContain("sentinel.example.invalid");
      const { type, ...rest } = config.worker.env.HYPERDRIVE as IBinding;
      expect(type).toBe("hyperdrive");
      expect(Object.keys(rest)).toEqual(["id"]);
    }
  });

  // the test above plants a url in named variables, so one nobody listed would
  // be empty during it. this holds what the config reads instead: the stage,
  // the build's commit and the preview build var, and nothing else.
  // WATCH_REPORT_DEPENDENCIES is read by a dependency while it loads, not by
  // the config
  test("the config's evaluation reads no environment variable beyond the stage, the commit and the preview build var", async () => {
    const allowed = [
      "CLOUDFLARE_ENV",
      "CF_PREVIEW",
      "WORKERS_CI_COMMIT_SHA",
      "WATCH_REPORT_DEPENDENCIES",
    ];
    for (const stage of [undefined, "production", "test"]) {
      const reads = await env_reads(stage);
      expect(reads.filter((name) => !allowed.includes(name))).toEqual([]);
    }
  });

  // a swap would put private documents behind the public domain
  test("each stage binds distinct public and private bucket names", async () => {
    const staging = await load();
    const production = await load("production");
    const test_stage = await load("test");
    expect(bucket(production, "UPLOADS_BUCKET")).toBe(
      "bg-platform-blob-public"
    );
    expect(bucket(production, "DOCS_BUCKET")).toBe("bg-platform-blob-private");
    expect(bucket(staging, "UPLOADS_BUCKET")).toBe(
      "bg-platform-blob-public-staging"
    );
    expect(bucket(staging, "DOCS_BUCKET")).toBe(
      "bg-platform-blob-private-staging"
    );
    expect(bucket(test_stage, "UPLOADS_BUCKET")).toBe(
      "bg-platform-blob-public-test"
    );
    expect(bucket(test_stage, "DOCS_BUCKET")).toBe(
      "bg-platform-blob-private-test"
    );
  });
});

describe("cloudflare.config.ts test stage", () => {
  test("serves test.better.giving from its own worker, with staging's sandbox services", async () => {
    const w = await load("test");
    const staging = await load();
    expect(w.name).toBe("bg-platform-test");
    const { HOSTED_SITE_ORIGIN_OVERRIDES: _, ...sandbox } = texts(staging);
    expect(texts(w)).toEqual({
      ...sandbox,
      STAGE: "test",
      AI_GATEWAY_ID: "bg-platform-test",
      BASE_URL: "https://test.better.giving",
      SITE_DOMAIN: "test.better.giving",
      TURNSTILE_SITE_KEY: "0x4AAAAAAG8CnPe8WRooZWXF",
      UPLOADS_PUBLIC_URL: "https://pub-4e6bd7d052cf435481240dbdb2446a89.r2.dev",
    });
    expect(of_type(w, "secret")).toEqual(of_type(staging, "secret"));
    expect(crons_of(w)).toEqual([]);
  });

  // a shared store would let a check on this site write into the hosted
  // project's data or production's
  test("shares no database, bucket, queue or rate limit with another stage", async () => {
    const stores = (w: IConfig["worker"]) => [
      (w.env.HYPERDRIVE as { id?: string }).id,
      bucket(w, "UPLOADS_BUCKET"),
      bucket(w, "DOCS_BUCKET"),
      w.env.QUEUE?.name,
      w.env.QUEUE_DLQ?.name,
      ...of_type(w, "rate-limit").map((k) => w.env[k]?.namespace),
    ];
    const own = stores(await load("test"));
    expect(own.every(Boolean)).toBe(true);
    const others = [
      ...stores(await load()),
      ...stores(await load("production")),
    ];
    expect(own.filter((s) => others.includes(s))).toEqual([]);
  });

  test("binds no hosting worker, while staging and production do", async () => {
    const test_stage = await load("test");
    expect(test_stage.env).not.toHaveProperty("HOSTING_CONTROL");
    expect(test_stage.env).not.toHaveProperty("TENANT_INGRESS");
    for (const w of [await load(), await load("production")]) {
      expect(w.env).toHaveProperty("HOSTING_CONTROL");
      expect(w.env).toHaveProperty("TENANT_INGRESS");
    }
  });
});

describe("cloudflare.config.ts queues", () => {
  test("each stage binds its own queue and dead letter queue, and consumes the first", async () => {
    const staging = await load();
    const production = await load("production");
    const test_stage = await load("test");
    for (const w of [staging, production, test_stage]) {
      expect(of_type(w, "queue")).toEqual(["QUEUE", "QUEUE_DLQ"]);
      const [consumer, ...rest] = consumers_of(w);
      expect(rest).toEqual([]);
      expect(consumer?.name).toBe(w.env.QUEUE?.name);
      expect(consumer?.deadLetterQueue).toBe(w.env.QUEUE_DLQ?.name);
      expect(w.env.QUEUE?.name).not.toBe(w.env.QUEUE_DLQ?.name);
    }
    expect(staging.env.QUEUE?.name).toBe("bg-platform-staging-queue");
    expect(staging.env.QUEUE_DLQ?.name).toBe("bg-platform-staging-dlq");
    expect(production.env.QUEUE?.name).toBe("better-giving-platform-queue");
    expect(production.env.QUEUE_DLQ?.name).toBe("better-giving-platform-dlq");
    expect(test_stage.env.QUEUE?.name).toBe("bg-platform-test-queue");
    expect(test_stage.env.QUEUE_DLQ?.name).toBe("bg-platform-test-dlq");
  });

  test("no queue name is shared between the stages", async () => {
    const names = async (stage?: string) => {
      const w = await load(stage);
      return [w.env.QUEUE?.name, w.env.QUEUE_DLQ?.name];
    };
    const [staging, production, test_stage] = [
      await names(),
      await names("production"),
      await names("test"),
    ];
    const all = [...staging, ...production, ...test_stage];
    expect(new Set(all).size).toBe(all.length);
  });

  // the nav ledger and the weekly country totals are written without a lock
  test("each stage runs one batch at a time", async () => {
    for (const w of [
      await load(),
      await load("production"),
      await load("test"),
    ]) {
      expect(consumers_of(w)[0]?.maxConcurrency).toBe(1);
    }
  });

  // a kind's retries are driven by the consumer; the queue's own max_retries
  // only bounds a message the consumer never acked
  test("the consumer's max_retries covers the most retries any kind takes", async () => {
    const { KINDS, retries_of } = await import("../lib/queue/registry");
    const most = Math.max(...KINDS.map(retries_of));
    for (const w of [
      await load(),
      await load("production"),
      await load("test"),
    ]) {
      expect(consumers_of(w)[0]?.maxRetries).toBeGreaterThanOrEqual(most);
    }
  });

  test("a bare build, with no stage named, is the staging queue", async () => {
    expect((await load()).env.QUEUE?.name).toBe("bg-platform-staging-queue");
  });
});

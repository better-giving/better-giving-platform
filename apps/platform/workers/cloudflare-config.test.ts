import { readFileSync } from "node:fs";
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
    triggers?: { type?: string; schedule?: string }[];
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

// the stage is picked by CLOUDFLARE_ENV when the config is evaluated
const load = async (stage?: string): Promise<IConfig["worker"]> => {
  vi.resetModules();
  if (stage) vi.stubEnv("CLOUDFLARE_ENV", stage);
  else vi.stubEnv("CLOUDFLARE_ENV", "");
  const mod = (await import("../cloudflare.config.ts")) as {
    default: IConfig;
  };
  return mod.default.worker;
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
  (w.triggers ?? []).map((t) => t.schedule).sort();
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

  // a fetch span records url.path, and the photo upload token is in the path
  // (`/photo/<token>` out, `/photo-upload/<token>` in); redactQueryString does
  // not touch paths
  test("logs are on and traces are off on both stages, and the compatibility flags hold", async () => {
    for (const w of [await load(), await load("production")]) {
      expect(w.observability?.enabled).toBe(true);
      expect(w.observability?.logs?.enabled).toBe(true);
      expect(w.observability?.traces?.enabled).toBe(false);
      expect(w.limits?.cpuMs).toBe(300000);
      expect(w.compatibilityFlags).toEqual([
        "nodejs_compat",
        "fetch_redirect_error",
      ]);
    }
  });

  test("both stages pin the compatibility date and run the three crons", async () => {
    for (const w of [await load(), await load("production")]) {
      expect(w.compatibilityDate).toBe("2026-12-01");
      expect(crons_of(w)).toEqual([
        "*/10 * * * *",
        "0 0 1 1,2,3,4,6,8,9,11 *",
        "0 0 2,5,8,11,14,17,20,23,26,29 * *",
      ]);
    }
  });

  // finnhub's api key rides `?token=`; magic-link urls carry a sign-in token
  test("query strings, which carry api keys and tokens, stay out of logged urls", async () => {
    for (const w of [await load(), await load("production")]) {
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
  test("both stages declare the same text vars, bar the two that belong to one", async () => {
    const staging = Object.keys(texts(await load())).sort();
    const production = Object.keys(texts(await load("production"))).sort();
    expect(staging.filter((k) => !production.includes(k))).toEqual([
      "HOSTED_SITE_ORIGIN_OVERRIDES",
    ]);
    expect(production.filter((k) => !staging.includes(k))).toEqual([
      "OWED_DEDUCTIONS",
    ]);
  });

  test("no text var is empty or a placeholder", async () => {
    for (const w of [await load(), await load("production")]) {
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
      expect(String(value), key).not.toMatch(/sandbox|staging/i);
    }
    expect(texts(production)).toMatchObject({
      PAYPAL_API_URL: "https://api-m.paypal.com",
      WISE_API_URL: "https://api.wise.com",
      NOWPAYMENTS_API_URL: "https://api.nowpayments.io/v1",
    });
  });

  // the build-only keys are read from the shell, never by the worker
  test("every server key that is neither a secret, optional nor build-only is declared on both stages", async () => {
    const { SERVER_KEYS, OPTIONAL_KEYS } = await import("../lib/env");
    const staging = await load();
    const production = await load("production");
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
    for (const w of [staging, production]) {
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
    expect(staging).toHaveLength(27);
    expect(production).toHaveLength(34);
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
    expect(staging).toContain("BLOB_PRIVATE_READ_WRITE_TOKEN");
    expect(production).toContain("BLOB_PRIVATE_READ_WRITE_TOKEN");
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
      "QSTASH_CURRENT_SIGNING_KEY",
      "QSTASH_NEXT_SIGNING_KEY",
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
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
    for (const w of [staging, production]) {
      for (const rule of RULES.filter((r) => r.period !== 300)) {
        const b = w.env[limiter_name(rule)];
        expect(b?.type, limiter_name(rule)).toBe("rate-limit");
        expect(b?.simple).toEqual({ limit: rule.limit, period: rule.period });
      }
      expect(new Set(ids(w)).size).toBe(ids(w).length);
    }
    const shared = ids(staging).filter((id) => ids(production).includes(id));
    expect(shared).toEqual([]);
  });

  test("the shared-window Durable Object is a sqlite class on both stages", async () => {
    for (const w of [await load(), await load("production")]) {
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
    for (const w of [staging, production]) {
      expect(of_type(w, "r2")).toEqual(["DOCS_BUCKET", "UPLOADS_BUCKET"]);
      expect(of_type(w, "send-email")).toEqual(["EMAIL"]);
    }
  });

  // the db opens on this binding on every stage and fails without it
  // (.server/pg/db-pool.ts), so both declare it, each with its own config
  test("both stages bind HYPERDRIVE, each with its own config id", async () => {
    const staging = await load();
    const production = await load("production");
    expect(of_type(staging, "hyperdrive")).toEqual(["HYPERDRIVE"]);
    expect(of_type(production, "hyperdrive")).toEqual(["HYPERDRIVE"]);
    expect(staging.env.HYPERDRIVE).toMatchObject({
      id: "2cf3ba18b52e4d5c8aeda999b63ffbac",
    });
    expect(production.env.HYPERDRIVE).toMatchObject({
      id: "c016e85fa44e49d1bffac9e77c05e3c5",
    });
    expect(staging.env.HYPERDRIVE).not.toEqual(production.env.HYPERDRIVE);
  });

  // the binding's `dev` url is written into the build's worker.config.json, and
  // the build task carries DATABASE_URL_UNPOOLED, so that variable must never
  // reach it: a build with the database's direct url would publish its password
  test("the hyperdrive dev url comes only from HYPERDRIVE_LOCAL_URL, never from the database url", async () => {
    vi.stubEnv(
      "DATABASE_URL_UNPOOLED",
      "postgres://sentinel-not-a-secret@x/db"
    );
    vi.stubEnv("DATABASE_URL", "postgres://sentinel-not-a-secret@x/db");
    vi.stubEnv("HYPERDRIVE_LOCAL_URL", "");
    expect(JSON.stringify((await load()).env)).not.toContain(
      "sentinel-not-a-secret"
    );
    expect((await load()).env.HYPERDRIVE).not.toHaveProperty("dev");
    vi.stubEnv("HYPERDRIVE_LOCAL_URL", "postgres://local@localhost/db");
    expect((await load()).env.HYPERDRIVE).toMatchObject({
      dev: { connectionString: "postgres://local@localhost/db" },
    });
    const production = await load("production");
    expect(JSON.stringify(production.env)).not.toContain("localhost");
    expect(production.env.HYPERDRIVE).not.toHaveProperty("dev");
  });

  // the local url lands in the build's worker.config.json, so no build task may
  // carry it: the shared build env list is what would pass it through
  test("no build task passes HYPERDRIVE_LOCAL_URL through", () => {
    const tasks = readFileSync(
      new URL("../../../vite.tasks.ts", import.meta.url),
      "utf8"
    );
    expect(tasks).not.toContain("HYPERDRIVE_LOCAL_URL");
  });

  // a swap would put private documents behind the public domain
  test("production names nothing staging names, and each bucket keeps its own name", async () => {
    const staging = await load();
    const production = await load("production");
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
    // a sandbox endpoint must not survive into production
    for (const value of Object.values(texts(production))) {
      expect(value).not.toMatch(/sandbox|staging/i);
    }
  });
});

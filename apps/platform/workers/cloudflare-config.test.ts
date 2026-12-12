import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";

// the config imports the worker entry for its build; the entry's own graph is
// not what is under test
vi.mock("./app.ts", () => ({ default: {} }));

interface IBinding {
  type: string;
  name?: string;
  value?: unknown;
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
  test("both stages declare the same text vars, bar the three that belong to one", async () => {
    const staging = Object.keys(texts(await load())).sort();
    const production = Object.keys(texts(await load("production"))).sort();
    expect(staging.filter((k) => !production.includes(k))).toEqual([
      "CRON_JOBS",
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
    expect(staging).toHaveLength(26);
    expect(production).toHaveLength(33);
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

  test("production restates the bucket and email bindings staging has", async () => {
    const staging = await load();
    const production = await load("production");
    for (const w of [staging, production]) {
      expect(of_type(w, "r2")).toEqual(["DOCS_BUCKET", "UPLOADS_BUCKET"]);
      expect(of_type(w, "send-email")).toEqual(["EMAIL"]);
    }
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

describe("cloudflare.config.ts queues", () => {
  test("each stage binds its own queue and dead letter queue, and consumes the first", async () => {
    const staging = await load();
    const production = await load("production");
    for (const w of [staging, production]) {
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
  });

  test("no queue name is shared between the stages", async () => {
    const names = async (stage?: string) => {
      const w = await load(stage);
      return [w.env.QUEUE?.name, w.env.QUEUE_DLQ?.name];
    };
    const [staging, production] = [await names(), await names("production")];
    expect(staging.filter((n) => production.includes(n))).toEqual([]);
  });

  // a kind's retries are driven by the consumer; the queue's own max_retries
  // only bounds a message the consumer never acked
  test("the consumer's max_retries covers the most retries any kind takes", async () => {
    const { KINDS, retries_of } = await import("../lib/queue/registry");
    const most = Math.max(...KINDS.map(retries_of));
    for (const w of [await load(), await load("production")]) {
      expect(consumers_of(w)[0]?.maxRetries).toBeGreaterThanOrEqual(most);
    }
  });

  test("staging sends on cloudflare and production stays on qstash", async () => {
    expect(texts(await load()).QUEUE_TRANSPORT).toBe("cloudflare");
    expect(texts(await load("production")).QUEUE_TRANSPORT).toBe("qstash");
  });

  test("a bare build, with no stage named, is the staging queue", async () => {
    expect((await load()).env.QUEUE?.name).toBe("bg-platform-staging-queue");
  });
});

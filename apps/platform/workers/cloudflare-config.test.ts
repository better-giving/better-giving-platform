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

  test("logs, traces and the compatibility flags hold on both stages", async () => {
    for (const w of [await load(), await load("production")]) {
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
  test("query strings, which carry api keys and tokens, stay out of logs and traces", async () => {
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

  test("vars hold only values the file knows: a placeholder or empty value would overwrite the dashboard's on deploy", async () => {
    const staging = await load();
    const production = await load("production");
    for (const w of [staging, production]) {
      for (const [key, value] of Object.entries(texts(w))) {
        expect(value, key).not.toBe("");
        expect(value, key).not.toBe("placeholder");
      }
    }
    expect(Object.keys(texts(staging)).sort()).toEqual([
      "NOWPAYMENTS_API_URL",
      "PAYPAL_API_URL",
      "STAGE",
      "WISE_API_URL",
    ]);
    expect(Object.keys(texts(production))).toEqual(["STAGE"]);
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

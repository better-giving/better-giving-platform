import { readFileSync } from "node:fs";
import { describe, expect, onTestFinished, test } from "vitest";
import { OPTIONAL_KEYS } from "@/env";
import {
  is_scrubbed_test_env_key,
  PROVIDER_PREFIXES,
  scrub_ambient_credentials,
  UNSET_TEST_ENV_KEYS,
} from "../../../../packages/core/config/scrub-test-env";
import vite_config from "../../vite.config";

function read_env_test(): Map<string, string> {
  const text = readFileSync(
    new URL("../../.env.test", import.meta.url),
    "utf8"
  );
  const entries = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    entries.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  return entries;
}

describe("scrub_ambient_credentials", () => {
  // vite.config.ts only scrubs the test_env copy passed to define and test.env,
  // so src/setup-tests-node.ts must clean process.env before tests run.
  test("runner boot leaves no scrubbed credential keys on process.env", () => {
    expect(Object.keys(process.env).filter(is_scrubbed_test_env_key)).toEqual(
      []
    );
  });

  // src/setup-tests-node.ts only cleans process.env in node workers, so
  // vite.config.ts must scrub test_env for browser define and project test.env.
  test("vite.config.ts strips ambient credentials from browser define and project test.env", () => {
    const prev_env = { ...process.env };
    onTestFinished(() => {
      for (const k of Object.keys(process.env)) {
        if (!(k in prev_env)) delete process.env[k];
      }
      Object.assign(process.env, prev_env);
    });
    process.env.OPENAI_API_KEY = "sk-ambient-test";
    process.env.HOSTING_TOKEN = "hosting-ambient-test";
    // with GITHUB_ACTIONS set, the config starts the test selection plugin in
    // this worker.
    delete process.env.GITHUB_ACTIONS;

    const resolved =
      typeof vite_config === "function"
        ? vite_config({ command: "serve", mode: "test" })
        : vite_config;
    if (resolved instanceof Promise) {
      throw new Error("expected synchronous vite config");
    }
    const projects = (resolved.test?.projects ?? []).filter(
      (
        p
      ): p is Exclude<
        typeof p,
        string | Promise<unknown> | ((...args: never[]) => unknown)
      > => typeof p === "object" && p !== null && "test" in p
    );
    const browser = projects.find((p) => p.test?.name === "browser");
    const node = projects.find((p) => p.test?.name === "node");

    expect(browser?.define).toBeDefined();
    expect(browser?.define).not.toHaveProperty("process.env.OPENAI_API_KEY");
    expect(browser?.define).not.toHaveProperty("process.env.HOSTING_TOKEN");
    expect(browser?.define?.["process.env.BASE_URL"]).toBe(
      JSON.stringify("http://localhost:4200")
    );

    expect(browser?.test?.env).not.toHaveProperty("OPENAI_API_KEY");
    expect(browser?.test?.env).not.toHaveProperty("HOSTING_TOKEN");
    expect(browser?.test?.env?.BASE_URL).toBe("http://localhost:4200");

    expect(node?.test?.env).not.toHaveProperty("OPENAI_API_KEY");
    expect(node?.test?.env).not.toHaveProperty("HOSTING_TOKEN");
    expect(node?.test?.env?.BASE_URL).toBe("http://localhost:4200");
  });

  test("scrubs provider credentials and unset test-env keys (even when undefined) while preserving filler and system vars", () => {
    const env: Record<string, string | undefined> = {
      PATH: "/usr/bin",
      STRIPE_SECRET_KEY: "sk_test_test-only-not-a-real-stripe-secret",
      BASE_URL: "http://localhost:4200",
      CLOUDFLARE_API_TOKEN: "cf-real-token",
      OPENAI_ORG_ID: "org-real",
      NEON_API_KEY: "neon-real",
      SANITY_READ_TOKEN: "sanity-real",
      AWS_SECRET_ACCESS_KEY: undefined,
      GITHUB_TOKEN: "ghp_real",
      HOSTING_TOKEN: "hosting-real-token",
      SENTRY_AUTH_TOKEN: "sntrys_real",
      ASSETS_S3_SECRET_ACCESS_KEY: "r2-secret",
      REQUIRED_KEYS: "SLACK_BOT_TOKEN",
      WORKERS_CI_COMMIT_SHA: "deadbeef",
      BLACKSMITH_VM_TOKEN: "vm-real",
    };

    const removed = scrub_ambient_credentials(env);

    expect(removed.sort()).toEqual([
      "ASSETS_S3_SECRET_ACCESS_KEY",
      "AWS_SECRET_ACCESS_KEY",
      "BLACKSMITH_VM_TOKEN",
      "CLOUDFLARE_API_TOKEN",
      "GITHUB_TOKEN",
      "HOSTING_TOKEN",
      "NEON_API_KEY",
      "OPENAI_ORG_ID",
      "REQUIRED_KEYS",
      "SANITY_READ_TOKEN",
      "SENTRY_AUTH_TOKEN",
      "WORKERS_CI_COMMIT_SHA",
    ]);
    expect("AWS_SECRET_ACCESS_KEY" in env).toBe(false);
    expect("CLOUDFLARE_API_TOKEN" in env).toBe(false);
    expect(env).toEqual({
      PATH: "/usr/bin",
      STRIPE_SECRET_KEY: "sk_test_test-only-not-a-real-stripe-secret",
      BASE_URL: "http://localhost:4200",
    });
  });

  test("matches every declared provider prefix and ignores near-misses and unrelated keys", () => {
    for (const prefix of PROVIDER_PREFIXES) {
      expect(is_scrubbed_test_env_key(`${prefix}TOKEN`)).toBe(true);
    }
    for (const key of [
      "MY_OPENAI_API_KEY",
      "CLOUDFLARE",
      "CF_ACCOUNT_ID",
      "CHECK_ENV_AMBIENT_ONLY",
      "NODE_OPTIONS",
      "DATABASE_URL",
    ]) {
      expect(is_scrubbed_test_env_key(key)).toBe(false);
    }
  });

  test("UNSET_TEST_ENV_KEYS stays in sync with OPTIONAL_KEYS and .env.test", () => {
    const env_test = read_env_test();
    expect(env_test.size).toBeGreaterThan(0);

    const populated_overlap = [...UNSET_TEST_ENV_KEYS].filter((k) =>
      Boolean(env_test.get(k))
    );
    expect(populated_overlap).toEqual([]);

    const missing_optional = OPTIONAL_KEYS.filter(
      (k) => !env_test.get(k) && !UNSET_TEST_ENV_KEYS.has(k)
    );
    expect(missing_optional).toEqual([]);
  });
});

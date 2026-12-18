import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { OPTIONAL_KEYS } from "../../lib/env";
import {
  is_scrubbed_test_env_key,
  PROVIDER_PREFIXES,
  scrub_ambient_credentials,
  UNSET_TEST_ENV_KEYS,
} from "../../utils/scrub-test-env";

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
  // pin: src/setup-tests-node.ts must scrub process.env before tests run
  // (vite.config.ts only scrubs the test_env copy passed to define and test.env).
  test("runner boot leaves no scrubbed credential keys on process.env", () => {
    expect(Object.keys(process.env).filter(is_scrubbed_test_env_key)).toEqual(
      []
    );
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
    };

    const removed = scrub_ambient_credentials(env);

    expect(removed.sort()).toEqual([
      "ASSETS_S3_SECRET_ACCESS_KEY",
      "AWS_SECRET_ACCESS_KEY",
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

  // pin: fails when OPTIONAL_KEYS or .env.test drifts out of sync with
  // UNSET_TEST_ENV_KEYS.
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

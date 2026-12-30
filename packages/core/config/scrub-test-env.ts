// ambient provider/cloud credentials an offline vitest run must never inherit
// from the shell or a local .env. keys populated in .env.test are already
// pinned to throwaway filler; these prefixes and keys cover external providers
// so unstubbed paths fail fast offline.
export const PROVIDER_PREFIXES = [
  "CLOUDFLARE_",
  "CF_API_",
  "WRANGLER_",
  "UPSTASH_",
  "QSTASH_",
  "VERCEL_",
  "OPENAI_",
  "ANTHROPIC_",
  "GEMINI_",
  "AWS_",
  "NEON_",
  "RESEND_",
  "SANITY_",
] as const;

export const PROVIDER_KEYS = new Set([
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "NPM_TOKEN",
  "GOOGLE_API_KEY",
  // the ci runner's own credential. the test selection plugin reads it in
  // vitest's main process, never in a worker.
  "BLACKSMITH_VM_TOKEN",
]);

// declared OPTIONAL_KEYS in @/env.ts (plus REQUIRED_KEYS and
// WORKERS_CI_COMMIT_SHA) that .env.test leaves absent or blank, scrubbed so
// shell exports or a local .env cannot leak into offline runs.
export const UNSET_TEST_ENV_KEYS = new Set([
  "SENTRY_DSN",
  "SENTRY_AUTH_TOKEN",
  "ALCHEMY_SIGNING_KEY_ETH_MAINNET",
  "ALCHEMY_SIGNING_KEY_BNB_MAINNET",
  "OWED_DEDUCTIONS",
  "STRIPE_CONNECT_ROUTING",
  "CONNECTOR_ORIGINS",
  "ANVIL_FSA_2026_TEMPLATE_ID",
  "COOKIE_CONSENT",
  "ASSETS_S3_ENDPOINT",
  "ASSETS_S3_BUCKET",
  "ASSETS_S3_ACCESS_KEY_ID",
  "ASSETS_S3_SECRET_ACCESS_KEY",
  "HOSTING_URL",
  "HOSTING_TOKEN",
  "HOSTED_SITE_ORIGIN_OVERRIDES",
  "DASH_BYPASS_KEY",
  "EMAIL_SKIP_RESERVED",
  "REQUIRED_KEYS",
  "WORKERS_CI_COMMIT_SHA",
]);

export function is_scrubbed_test_env_key(key: string): boolean {
  if (PROVIDER_KEYS.has(key) || UNSET_TEST_ENV_KEYS.has(key)) return true;
  return PROVIDER_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function scrub_ambient_credentials(
  target: Record<string, string | undefined>
): string[] {
  const removed: string[] = [];
  for (const key of Object.keys(target)) {
    if (!is_scrubbed_test_env_key(key)) continue;
    delete target[key];
    removed.push(key);
  }
  return removed;
}

import { client_ip } from "#/.server/auth/rate-limit";

// the platform's rate limits, checked once at the top of the worker's fetch,
// before the route handler. they moved here from the host's firewall rules;
// the rule numbers below are that firewall's.
//
// most rules use the Workers rate limit binding: period 10 or 60 s only,
// approximate, counted per location. one binding per {limit, period} pair
// serves every rule with that pair, because the key carries the rule number
// (`<rule>:<ip>`), so a rule's limit changes in one place per pair.
// cloudflare.config.ts declares the same
// pairs under the names `limiter_name` builds; a test holds the two together.
// rule 11, 20 per 300 s for all callers, is a Durable Object.
//
// nothing is limited where a binding is absent (local dev, tests, node
// scripts), and a failing binding lets the request through.

export interface IRateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
export interface IWindowStub {
  hit(
    limit: number,
    window_s: number
  ): Promise<{ ok: boolean; retry_after: number }>;
}

export interface IRateLimitEnv {
  [binding: `RATE_LIMIT_${number}_${number}`]: IRateLimiter | undefined;
  /** optional secret: a request carrying it in `x-dash-bypass` skips the
   * rules marked `bypassable` */
  DASH_BYPASS_KEY?: string;
}
export interface IRateLimitCtx {
  exports?: {
    RateLimitWindow?: { getByName(name: string): IWindowStub };
  };
}

interface IRule {
  id: number;
  /** any method when absent */
  method?: "POST";
  path: string;
  /** `path` is a prefix, not the whole path */
  prefix?: true;
  limit: number;
  period: 10 | 60 | 300;
  /** a matching `x-dash-bypass` skips this rule (rule 1) */
  bypassable?: true;
}

// rule 11 sits before rule 12 on purpose: a call turned away by the shared
// bucket never spends the caller's own quota
export const RULES: readonly IRule[] = [
  {
    id: 2,
    method: "POST",
    path: "/api/donation-intents",
    limit: 10,
    period: 60,
  },
  { id: 3, method: "POST", path: "/api/file-upload", limit: 5, period: 60 },
  { id: 4, path: "/api/wise", prefix: true, limit: 10, period: 60 },
  { id: 5, method: "POST", path: "/login", limit: 10, period: 60 },
  { id: 6, method: "POST", path: "/login/reset", limit: 3, period: 60 },
  { id: 7, method: "POST", path: "/signup", limit: 5, period: 60 },
  { id: 8, method: "POST", path: "/signup/confirm", limit: 5, period: 60 },
  {
    id: 9,
    path: "/api/auth",
    prefix: true,
    limit: 20,
    period: 60,
    bypassable: true,
  },
  { id: 10, method: "POST", path: "/", limit: 3, period: 60 },
  {
    id: 11,
    method: "POST",
    path: "/api/donation-notifications",
    limit: 20,
    period: 300,
  },
  {
    id: 12,
    method: "POST",
    path: "/api/donation-notifications",
    limit: 5,
    period: 60,
  },
];

const SHARED_BUCKET = "donation-notifications";

/** the binding that holds a rule's {limit, period} */
export const limiter_name = (rule: Pick<IRule, "limit" | "period">) =>
  `RATE_LIMIT_${rule.limit}_${rule.period}` as const;

const trim_slash = (path: string) =>
  path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

// the page a single-fetch data request stands for, as the router's server
// reads it (getNormalizedPath in react-router's server-runtime/urls): the
// client sends `/login.data` for `/login` and `/login/_.data` for `/login/`,
// the root being `/_.data`. a client-side form post goes to the data url and
// runs the same action, so it counts against its page's rule. the `_routes`
// and `index` search params never touch the pathname.
const page_of = (pathname: string) =>
  (pathname.endsWith("/_.data")
    ? pathname.slice(0, -"_.data".length)
    : pathname.replace(/\.data$/, "")) || "/";

export const rules_for = (method: string, pathname: string): IRule[] => {
  const path = trim_slash(page_of(pathname));
  return RULES.filter(
    (r) =>
      (!r.method || r.method === method) &&
      (r.prefix ? path.startsWith(r.path) : path === r.path)
  );
};

const encoder = new TextEncoder();
const digest = async (s: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(s)));

/** compares the sha-256 of each side, so the comparison's time does not depend
 * on where they first differ or on either one's length */
const bypass_matches = async (given: string | null, secret?: string) => {
  if (!given || !secret) return false;
  const [a, b] = await Promise.all([digest(given), digest(secret)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
};

const too_many = (retry_after: number) =>
  new Response(`Too many requests. Try again in ${retry_after} seconds.`, {
    status: 429,
    headers: {
      "retry-after": String(retry_after),
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });

/** a 429 when the request is over a limit, else null */
export async function check_rate_limit(
  request: Request,
  env: IRateLimitEnv,
  ctx: IRateLimitCtx
): Promise<Response | null> {
  const rules = rules_for(request.method, new URL(request.url).pathname);
  if (rules.length === 0) return null;

  // the shared bucket needs no address; an address-keyed rule without one is
  // skipped, and that is logged once for the request
  const ip = client_ip(request.headers);
  if (!ip && rules.some((r) => r.period !== 300)) {
    console.debug({ event: "rate_limit_no_ip", rules: rules.map((r) => r.id) });
  }

  for (const rule of rules) {
    if (
      rule.bypassable &&
      (await bypass_matches(
        request.headers.get("x-dash-bypass"),
        env.DASH_BYPASS_KEY
      ))
    ) {
      continue;
    }
    try {
      if (rule.period === 300) {
        const bucket = ctx.exports?.RateLimitWindow?.getByName(SHARED_BUCKET);
        if (!bucket) continue;
        const verdict = await bucket.hit(rule.limit, rule.period);
        if (!verdict.ok) return too_many(verdict.retry_after);
        continue;
      }
      const limiter = env[limiter_name(rule)];
      if (!ip || !limiter) continue;
      const { success } = await limiter.limit({ key: `${rule.id}:${ip}` });
      if (!success) return too_many(rule.period);
    } catch (err) {
      // the limiter is a guard, not a dependency: its failure is not the
      // caller's
      console.warn({
        event: "rate_limit_error",
        rule: rule.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return null;
}

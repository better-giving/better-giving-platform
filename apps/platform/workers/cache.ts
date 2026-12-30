import { prefers_markdown } from "#/.server/markdown/negotiate";
import type { IWorkerCtx } from "$/cloudflare";

// `caches.default` wrapper for public GET responses declaring
// `Cache-Control: public, s-maxage=<seconds>`.
//
// cloudflare's cache ignores arbitrary `Vary` headers and keys on the request
// url, so requests tied to caller state, `?referrer=` cookie writes, or
// markdown negotiation bypass it, and responses with `Set-Cookie` or unsafe
// `Vary` headers are never stored.

export interface IWorkerCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

// cookies that alter a response or trigger Set-Cookie on public routes:
// - bg-session / donations: session and donor intent (src/.server/cookie.ts)
// - bg-campaign-return-* / bg-campaign-thanks-*: checkout and receipt selection (src/.server/cookie.ts)
// - bg-draft: pre-verification registrant grant (src/.server/auth/draft-grant.ts)
// - bg-toast: flash toast cleared by src/root-loader.ts on every page
// analytics/consent cookies (cc_cookie, _ga*), dashboard_rail, and
// bg-registration (read only on ?referrer= or /register) stay cacheable so
// returning visitors keep getting cache hits
const BYPASS_COOKIES = new Set([
  "bg-session",
  "bg-draft",
  "donations",
  "bg-toast",
]);

const BETTER_AUTH_PREFIX = "better-auth.";
const CAMPAIGN_RETURN_PREFIX = "bg-campaign-return-";
const CAMPAIGN_THANKS_PREFIX = "bg-campaign-thanks-";
const CACHEABLE_STATUSES = new Set([200, 301, 308]);
// `accept` is safe because markdown-preferring requests bypass before lookup,
// leaving HTML/JSON/data callers on a single representation per url
const SAFE_VARY = new Set(["accept-encoding", "accept"]);

function default_cache(): IWorkerCache | undefined {
  return (globalThis as { caches?: { default?: IWorkerCache } }).caches
    ?.default;
}

function is_bypass_cookie(raw_name: string): boolean {
  if (BYPASS_COOKIES.has(raw_name)) return true;
  if (raw_name.startsWith(CAMPAIGN_RETURN_PREFIX)) return true;
  if (raw_name.startsWith(CAMPAIGN_THANKS_PREFIX)) return true;
  const unprefixed = raw_name.startsWith("__Secure-")
    ? raw_name.slice("__Secure-".length)
    : raw_name.startsWith("__Host-")
      ? raw_name.slice("__Host-".length)
      : raw_name;
  return unprefixed.startsWith(BETTER_AUTH_PREFIX);
}

function has_bypass_cookie(cookie_header: string | null): boolean {
  if (!cookie_header) return false;
  for (const part of cookie_header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (name && is_bypass_cookie(name)) return true;
  }
  return false;
}

export function should_bypass_request(request: Request): boolean {
  if (request.method.toUpperCase() !== "GET") return true;
  if (request.headers.has("authorization")) return true;
  if (has_bypass_cookie(request.headers.get("cookie"))) return true;
  if (prefers_markdown(request.headers.get("accept"))) return true;
  if (new URL(request.url).searchParams.has("referrer")) return true;
  return false;
}

export function cache_key_for(request: Request): Request {
  // headerless GET key carrying only the url so browsers share one cache entry,
  // while HTML (`/path`) and single-fetch payloads (`/path.data`) stay separated
  // by pathname
  return new Request(request.url, { method: "GET" });
}

function has_safe_vary(vary_header: string | null): boolean {
  if (!vary_header) return true;
  for (const raw of vary_header.split(",")) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    if (!SAFE_VARY.has(token)) return false;
  }
  return true;
}

function unquote(value: string): string {
  return value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1)
    : value;
}

function has_cacheable_control(header: string | null): boolean {
  if (!header) return false;
  let is_public = false;
  let s_maxage: number | null = null;

  for (const raw of header.split(",")) {
    const part = raw.trim();
    if (!part) continue;
    const eq = part.indexOf("=");
    const name = (eq === -1 ? part : part.slice(0, eq)).trim().toLowerCase();
    if (name === "private" || name === "no-store" || name === "no-cache") {
      return false;
    }
    if (name === "public") {
      is_public = true;
      continue;
    }
    if (name === "s-maxage") {
      if (eq === -1) return false;
      const val = unquote(part.slice(eq + 1).trim());
      if (!/^\d+$/.test(val)) return false;
      const seconds = Number(val);
      if (!Number.isSafeInteger(seconds) || seconds <= 0) return false;
      s_maxage = s_maxage === null ? seconds : Math.min(s_maxage, seconds);
    }
  }

  return is_public && s_maxage !== null && s_maxage > 0;
}

export function can_cache_response(response: Response): boolean {
  if (!CACHEABLE_STATUSES.has(response.status)) return false;
  if (response.headers.has("set-cookie")) return false;
  if (!has_safe_vary(response.headers.get("vary"))) return false;
  return has_cacheable_control(response.headers.get("cache-control"));
}

export async function with_worker_cache(
  request: Request,
  ctx: IWorkerCtx,
  origin: () => Promise<Response>,
  cache: IWorkerCache | undefined = default_cache()
): Promise<Response> {
  if (!cache || should_bypass_request(request)) {
    return origin();
  }

  const key = cache_key_for(request);
  try {
    const hit = await cache.match(key);
    if (hit) return hit;
  } catch {
    // fail open: a cache lookup error must never block the origin response
  }

  const response = await origin();
  if (can_cache_response(response)) {
    const to_store = response.clone();
    ctx.waitUntil(
      Promise.resolve()
        .then(() => cache.put(key, to_store))
        .catch(() => {})
    );
  }
  return response;
}

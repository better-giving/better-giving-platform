// `/donations/:id` stays frameable alongside `/forms/:id` and
// `/donate-widget/:id` because plain `<iframe src="…">` embeds navigate to it
// after checkout (apps/platform/src/components/donation/common/redirect.ts).
const FRAMEABLE_ROUTE =
  /^\/(?:(?:forms|donate-widget|donations)\/[^/]+\/?|form-embed\.js)$/i;

const ALWAYS_HEADERS: readonly [string, string][] = [
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  // Omit `payment` so Apple Pay / Google Pay and `<iframe allow="payment">`
  // keep working.
  ["Permissions-Policy", "camera=(), microphone=(), geolocation=()"],
];

const FRAME_HEADERS: readonly [string, string][] = [
  ["X-Frame-Options", "SAMEORIGIN"],
  ["Content-Security-Policy", "frame-ancestors 'self'"],
];

export const ROBOTS_NOINDEX_HEADER = "noindex, nofollow";

export const robots_noindex = (
  env: { ROBOTS_NOINDEX?: string } = process.env
): boolean => env.ROBOTS_NOINDEX === "on";

export function with_security_headers(
  request: Request,
  response: Response
): Response {
  // WebSocket upgrades return 101 with `.webSocket`; `new Response` rejects 101.
  if (response.status === 101) return response;

  // Redirects and `caches.default` responses carry immutable headers; copying
  // through `Headers` avoids mutating them and keeps duplicate `Set-Cookie`
  // headers intact.
  const headers = new Headers(response.headers);
  for (const [name, value] of ALWAYS_HEADERS) {
    if (!headers.has(name)) headers.set(name, value);
  }
  if (robots_noindex()) {
    headers.set("X-Robots-Tag", ROBOTS_NOINDEX_HEADER);
  }
  if (!FRAMEABLE_ROUTE.test(new URL(request.url).pathname)) {
    for (const [name, value] of FRAME_HEADERS) {
      if (!headers.has(name)) headers.set(name, value);
    }
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** the cloudflare build's `ip-headers`: Cloudflare sets `cf-connecting-ip` to
 * the connecting client and overwrites a client-sent one, so it is read first.
 * `x-forwarded-for` stays as the fallback for a request that did not come
 * through Cloudflare's proxy (a local preview, a service binding). */
export const IP_HEADERS: readonly string[] = [
  "cf-connecting-ip",
  "x-forwarded-for",
];

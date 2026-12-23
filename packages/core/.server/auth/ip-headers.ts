/** the headers that name the caller, in the order they are read. also
 * better-auth's `advanced.ipAddress.ipAddressHeaders`
 * (apps/platform/src/.server/auth/options.ts), and read the way it reads them,
 * so "who is calling" is one answer whether the request reached better-auth's
 * router or a loader. Cloudflare sets `cf-connecting-ip` to the connecting
 * client and overwrites a client-sent one, so it is read first.
 * `x-forwarded-for` stays as the fallback for a request that did not come
 * through Cloudflare's proxy (a local preview, a service binding). */
export const IP_HEADERS: readonly string[] = [
  "cf-connecting-ip",
  "x-forwarded-for",
];

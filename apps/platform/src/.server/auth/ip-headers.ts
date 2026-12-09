/** the headers that name the caller, in the order they are read. also
 * better-auth's `advanced.ipAddress.ipAddressHeaders` (options.ts), and read
 * the way it reads them, so "who is calling" is one answer whether the request
 * reached better-auth's router or a loader. vercel overwrites
 * `x-forwarded-for` at its edge; nothing documents a client-sent
 * `x-vercel-forwarded-for` being stripped, so that one is never read.
 *
 * the cloudflare build swaps this module for `ip-headers.workers.ts`
 * (WORKERS_SWAPS in plugins/workers-swaps.ts), so every import of it spells
 * `#/.server/auth/ip-headers`. */
export const IP_HEADERS: readonly string[] = ["x-forwarded-for"];

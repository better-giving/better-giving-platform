export const RAIL_COOKIE = "dashboard_rail";

/** the rail's saved choice, read in a layout loader so the first render
 *  (server and client) already has it: a client-side read would draw the open
 *  sidebar and then animate it shut for everyone who collapsed it */
export function rail_from(request: Request): boolean {
  const cookie = request.headers.get("cookie") ?? "";
  return new RegExp(`(?:^|;\\s*)${RAIL_COOKIE}=1(?:;|$)`).test(cookie);
}

/** not HttpOnly: the toggle writes it from the browser */
export function save_rail(collapsed: boolean) {
  // oxlint-disable-next-line unicorn/no-document-cookie -- a one-flag ui preference, written where it is read back by the loaders
  document.cookie = `${RAIL_COOKIE}=${collapsed ? 1 : 0}; Path=/; SameSite=Lax; Max-Age=31536000`;
}

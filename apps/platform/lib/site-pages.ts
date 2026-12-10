/** the admin pages of a hosted nonprofit: the landing and what sits under it
 * (payouts, grant items, deposit and transfer), savings, investments, banking
 * and referrals. the one list that draws the menu and gates the layout, for a
 * person signed in through the site and for a Better Giving account alike */
export const SITE_PAGES = [
  "dashboard",
  "savings",
  "investments",
  "banking",
  "referrals",
] as const;

export const landing_of = (npo_id: number) => `/admin/${npo_id}/dashboard`;

/** whether `pathname` is one of the nonprofit's allow-listed pages: exactly
 * `/admin/<id>/<page>` or something under it. a different id, a trailing
 * traversal and a prefix that only looks alike (`/admin/1/dashboardx`) are not */
export function is_site_page(npo_id: number, pathname: string): boolean {
  const segments = pathname.split("/");
  // ["", "admin", id, page, ...rest]
  if (segments.length < 4) return false;
  if (segments[0] !== "" || segments[1] !== "admin") return false;
  if (segments[2] !== String(npo_id)) return false;
  if (!SITE_PAGES.includes(segments[3] as (typeof SITE_PAGES)[number])) {
    return false;
  }
  return !segments.some((s) => s === ".." || s === ".");
}

/** `next` as a path inside the nonprofit's allowed pages, else its landing.
 * a path only: anything that parses with a host, a scheme or a second leading
 * slash is dropped before it is looked at */
export function next_of(npo_id: number, next: string | null): string {
  if (typeof next !== "string" || !next.startsWith("/")) {
    return landing_of(npo_id);
  }
  if (next.startsWith("//") || next.includes("\\") || /[\r\n\t]/.test(next)) {
    return landing_of(npo_id);
  }
  let url: URL;
  try {
    url = new URL(next, "http://self.invalid");
  } catch {
    return landing_of(npo_id);
  }
  if (url.origin !== "http://self.invalid") return landing_of(npo_id);
  if (!is_site_page(npo_id, url.pathname)) return landing_of(npo_id);
  return url.pathname + url.search;
}

/** whether the request is a plain form post, as the bank code step sends */
export const is_form = (request: Request): boolean => {
  const type = request.headers.get("content-type") ?? "";
  return (
    type.startsWith("application/x-www-form-urlencoded") ||
    type.startsWith("multipart/form-data")
  );
};

/** the one page that takes the code step's form posts */
export const is_bank_code_page = (npo_id: number, pathname: string) =>
  pathname === `/admin/${npo_id}/banking/new`;

/** whether `pathname` is under the nonprofit's banking pages */
export const is_banking_page = (npo_id: number, pathname: string) =>
  pathname === `/admin/${npo_id}/banking` ||
  pathname.startsWith(`/admin/${npo_id}/banking/`);

/** the cookie a person signed in through a hosted site carries */
export const SITE_SESSION_COOKIE = "bg_site_session";

/** whether the request carries that cookie, which is all a caller needs to know
 * before it loads the session code */
export const has_site_cookie = (request: Request): boolean =>
  (request.headers.get("cookie") ?? "").includes(`${SITE_SESSION_COOKIE}=`);

/** the nonprofit of the admin page a same-origin call was made from, read off
 * its `Referer`: a number for an admin page, null for any other page of the
 * app (the referral payout, registration), undefined when there is nothing to
 * go by (no referer, another origin). a hint only, for a route that has no
 * nonprofit in its own path: it picks which of the caller's own identities
 * acts, and each keeps its own rights, so a made-up one raises nothing */
export const page_npo_of = (request: Request): number | null | undefined => {
  const from = request.headers.get("referer");
  if (!from) return undefined;
  try {
    const url = new URL(from);
    if (url.origin !== new URL(request.url).origin) return undefined;
    const id = url.pathname.match(/^\/admin\/(\d+)(?:\/|$)/)?.[1];
    return id ? Number(id) : null;
  } catch {
    return undefined;
  }
};

/** the id a site session answers to where a user id is asked for (the layout's
 * stand-in user, the folder an upload lands in, a recipient's grant): the same
 * for every request of one session, and no account's. here, not with the
 * session code, because the middleware reads it and must not load node:crypto */
export const site_user_id = (s: { id: string }) => `site-${s.id.slice(0, 16)}`;

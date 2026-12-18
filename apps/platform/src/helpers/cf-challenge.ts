import { isRouteErrorResponse } from "react-router";

/** true when a submit's `.data` request met a Cloudflare Managed Challenge.
 * the challenge page is a 403 without React Router's response header, so React
 * Router throws it as a route error response whose `data` is the page's HTML.
 * only the challenge page carries `_cf_chl_opt`; a Cloudflare block page or the
 * app's own 403 does not. */
export function is_cf_challenge(err: unknown): boolean {
  return (
    isRouteErrorResponse(err) &&
    err.status === 403 &&
    typeof err.data === "string" &&
    err.data.includes("_cf_chl_opt")
  );
}

import { isRouteErrorResponse } from "react-router";

export const RATE_LIMIT_MSG = "Too many attempts. Wait a minute and try again.";

/** true when a submit's `.data` request was turned away by the worker rate
 * limiter, which answers 429 before React Router runs the action. */
export function is_rate_limited(err: unknown): boolean {
  return isRouteErrorResponse(err) && err.status === 429;
}

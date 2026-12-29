import { isRouteErrorResponse } from "react-router";

export const RATE_LIMIT_MSG = "Too many attempts. Wait a minute and try again.";

/** true when a submit's `.data` request was turned away by the worker rate
 * limiter, which answers 429 before React Router runs the action. */
export function is_rate_limited(err: unknown): boolean {
  return isRouteErrorResponse(err) && err.status === 429;
}

/** form-level validation payload returned by auth `clientAction`s on 429 so
 * typed inputs stay mounted while the notice renders and receives focus. */
export function rate_limit_form_error() {
  return {
    errors: {
      root: { server: { type: "value", message: RATE_LIMIT_MSG } },
    },
    receivedValues: {},
  };
}

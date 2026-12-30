import { isRouteErrorResponse } from "react-router";

export const RATE_LIMIT_CAUSE = "Too many attempts.";
export const RATE_LIMIT_ACTION = "Wait a minute and try again.";
export const RATE_LIMIT_MSG = `${RATE_LIMIT_CAUSE} ${RATE_LIMIT_ACTION}`;

/** Matches any React Router 429 error response, including one the Worker
 * returns before the action runs. */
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

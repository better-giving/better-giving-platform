import type Stripe from "stripe";

export interface IMetadata extends Stripe.Metadata {
  order_id: string;
  /** @legacy attributes */
  [key: string]: string;
}

export const STRIPE_AUTH_FAILURE_MSG =
  "Your bank couldn't verify this card. Try again or use another card.";

const AUTH_FAILURE_CODES = new Set<string>([
  "payment_intent_authentication_failure",
  "setup_intent_authentication_failure",
  "authentication_failure",
]);

/** whether a stripe error code is a failed 3-D Secure / bank card check */
export const is_auth_failure = (code?: string | null): boolean =>
  code != null && AUTH_FAILURE_CODES.has(code);

/** donor-facing reason for a stripe payment or setup failure; maps 3DS
 * authentication failures away from stripe's developer-facing text */
export const stripe_error_reason = (
  err?: { code?: string | null; message?: string | null } | null
): string | undefined => {
  if (is_auth_failure(err?.code)) return STRIPE_AUTH_FAILURE_MSG;
  return err?.message ?? undefined;
};

import { describe, expect, test } from "vitest";
import { is_auth_failure, stripe_error_reason } from "./stripe";

const BANK_VERIFY_MSG =
  "Your bank couldn't verify this card. Try again or use another card.";

describe("stripe authentication failure mapping", () => {
  test.each([
    "payment_intent_authentication_failure",
    "setup_intent_authentication_failure",
    "authentication_failure",
  ])("maps %s to the donor-facing bank verification message", (code) => {
    expect(is_auth_failure(code)).toBe(true);
    expect(
      stripe_error_reason({
        code,
        message:
          "The provided PaymentMethod has failed authentication. You can provide payment_method_data or a new PaymentMethod.",
      })
    ).toBe(BANK_VERIFY_MSG);
  });

  test("passes through non-authentication stripe error messages", () => {
    expect(is_auth_failure("card_declined")).toBe(false);
    expect(is_auth_failure(null)).toBe(false);
    expect(is_auth_failure(undefined)).toBe(false);
    expect(
      stripe_error_reason({
        code: "card_declined",
        message: "Your card was declined.",
      })
    ).toBe("Your card was declined.");
    expect(stripe_error_reason(null)).toBeUndefined();
    expect(stripe_error_reason({ code: "api_error" })).toBeUndefined();
  });
});

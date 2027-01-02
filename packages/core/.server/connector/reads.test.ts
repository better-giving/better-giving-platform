import { describe, expect, test } from "vitest";
import { payment_method } from "./reads";

describe("payment_method", () => {
  test.each([
    ["stocks", "stock"],
    ["ira_qcd", "ira_qcd"],
    ["match", "employer_match"],
    ["wire", "wire"],
    ["cash", "cash"],
    ["check", "check"],
    ["cheque", "check"],
    ["crypto:btc", "crypto"],
    ["daf", "daf"],
    ["chariot", "daf"],
    ["venmo", "venmo"],
    ["paypal:venmo", "venmo"],
    ["paypal:card", "paypal"],
    ["stripe:us_bank_account", "ach"],
    ["stripe:ach", "ach"],
    ["stripe:card", "card"],
    ["stripe", "card"],
    ["unknown", "card"],
  ] as const)("maps %s to %s", (via, expected) => {
    expect(payment_method(via)).toBe(expected);
  });
});

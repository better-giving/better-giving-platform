import { describe, expect, test } from "vitest";
import { bank_summary, summary_currency } from "./summary";

describe("bank_summary", () => {
  test("the last four digits of an account number", () => {
    expect(bank_summary("USD", "000123456789")).toBe(
      "USD account ending in 6789"
    );
    expect(bank_summary("USD", "1234")).toBe("USD account ending in 1234");
  });

  test("a padded number is trimmed before its last four are taken", () => {
    expect(bank_summary("USD", " 0412 ")).toBe("USD account ending in 0412");
  });

  test("a number under four digits, or none, leaves only the currency", () => {
    expect(bank_summary("USD", "123")).toBe("USD account");
    expect(bank_summary("USD", "  12 ")).toBe("USD account");
    expect(bank_summary("USD", "")).toBe("USD account");
    expect(bank_summary("USD", undefined)).toBe("USD account");
  });

  test("a lower-case currency is shown upper-case", () => {
    expect(bank_summary("eur", "123")).toBe("EUR account");
    expect(bank_summary("eur", "DE89370400440532013000")).toBe(
      "EUR account ending in 3000"
    );
  });
});

describe("summary_currency", () => {
  test.each([
    [bank_summary("USD", "000123456789"), "USD"],
    [bank_summary("eur", undefined), "EUR"],
    ["Test Bank ***1234", undefined],
    ["Test USD account ending in 1234", undefined],
    ["", undefined],
  ])("of %j is %s", (summary, currency) => {
    expect(summary_currency(summary)).toBe(currency);
  });
});

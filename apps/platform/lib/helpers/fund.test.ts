import { describe, expect, test } from "vitest";
import { fund_has_sponsored } from "./fund";

describe("fund_has_sponsored", () => {
  test("one sponsored member among plain ones is enough", () => {
    expect(
      fund_has_sponsored([
        { fiscal_sponsored: false },
        { fiscal_sponsored: true },
      ])
    ).toBe(true);
  });

  test("a fund with no sponsored member, or no members, is not sponsored", () => {
    expect(fund_has_sponsored([{ fiscal_sponsored: false }])).toBe(false);
    expect(fund_has_sponsored([])).toBe(false);
  });
});

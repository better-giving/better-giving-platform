import { describe, expect, test } from "vitest";
import { connector_return_url } from "./return-url";

const PRODUCTION = "https://app.connect.better.giving/connect/return";

describe("connector_return_url", () => {
  test("production ignores CONNECTOR_RETURN_URL", () => {
    expect(
      connector_return_url({
        STAGE: "production",
        CONNECTOR_RETURN_URL: "https://evil.example/steal",
      })
    ).toBe(PRODUCTION);
  });

  test("staging returns the configured absolute url", () => {
    expect(
      connector_return_url({
        STAGE: "staging",
        CONNECTOR_RETURN_URL: "https://evil.example/steal",
      })
    ).toBe("https://evil.example/steal");
  });

  test("an unset override and an unset STAGE return the production url", () => {
    expect(connector_return_url({})).toBe(PRODUCTION);
  });
});

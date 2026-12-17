import { afterEach, describe, expect, test, vi } from "vitest";
import { connector_return_url } from "./return-url";

const DECLARED = "https://staging.connector.example/connect/return";

afterEach(() => vi.unstubAllEnvs());

describe("connector_return_url", () => {
  test.each([DECLARED, "http://localhost:4200/connect/return"])(
    "returns the configured URL %s",
    (url) => {
      expect(connector_return_url({ CONNECTOR_RETURN_URL: url })).toBe(url);
    }
  );

  test("trims surrounding whitespace on a configured URL", () => {
    expect(
      connector_return_url({ CONNECTOR_RETURN_URL: `  ${DECLARED}  ` })
    ).toBe(DECLARED);
  });

  test("reads process.env.CONNECTOR_RETURN_URL regardless of STAGE", () => {
    vi.stubEnv("STAGE", "production");
    vi.stubEnv("CONNECTOR_RETURN_URL", DECLARED);
    expect(connector_return_url()).toBe(DECLARED);
  });

  test.each([
    ["absent", undefined],
    ["empty", ""],
    ["blank", "   "],
    ["not a URL", "not-a-url"],
    ["not http(s)", "ftp://staging.example/return"],
    [
      "a URL with embedded credentials",
      "https://user:pass@staging.example/return",
    ],
  ])("throws when CONNECTOR_RETURN_URL is %s", (_case, value) => {
    expect(() => connector_return_url({ CONNECTOR_RETURN_URL: value })).toThrow(
      /CONNECTOR_RETURN_URL/
    );
  });
});

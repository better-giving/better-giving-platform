import { afterEach, describe, expect, test, vi } from "vitest";
import { connector_return_url, PRODUCTION_RETURN_URL } from "./return-url";

const DECLARED = "https://staging.connector.example/connect/return";

afterEach(() => vi.unstubAllEnvs());

describe("connector_return_url", () => {
  test.each([DECLARED, "http://localhost:4200/connect/return"])(
    "returns the configured URL %s",
    (url) => {
      expect(connector_return_url({ CONNECTOR_RETURN_URL: url })).toBe(url);
    }
  );

  test("defaults to the production URL", () => {
    expect(connector_return_url({})).toBe(PRODUCTION_RETURN_URL);
  });

  test("STAGE=production still uses the configured URL", () => {
    vi.stubEnv("STAGE", "production");
    vi.stubEnv("CONNECTOR_RETURN_URL", DECLARED);
    expect(connector_return_url()).toBe(DECLARED);
  });

  test.each([
    ["blank", "   "],
    ["not a url", "not-a-url"],
    ["not http(s)", "ftp://staging.example/return"],
  ])("a value that is %s falls back to the production URL", (_case, value) => {
    expect(connector_return_url({ CONNECTOR_RETURN_URL: value })).toBe(
      PRODUCTION_RETURN_URL
    );
  });
});

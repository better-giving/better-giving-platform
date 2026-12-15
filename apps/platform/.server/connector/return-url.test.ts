import { afterEach, describe, expect, test, vi } from "vitest";
import { connector_return_url, PRODUCTION_RETURN_URL } from "./return-url";

const DECLARED = "https://staging.connector.example/connect/return";

afterEach(() => vi.unstubAllEnvs());

describe("connector_return_url", () => {
  // the declaration is the whole answer, on every stage
  test("returns the declared absolute url", () => {
    expect(connector_return_url({ CONNECTOR_RETURN_URL: DECLARED })).toBe(
      DECLARED
    );
  });

  test("an unset declaration returns the production url", () => {
    expect(connector_return_url({})).toBe(PRODUCTION_RETURN_URL);
  });

  // production is a stage like any other: what it returns is what its deploy
  // config declares, and nothing here asks which stage it is
  test("a production STAGE no longer overrides the declaration", () => {
    vi.stubEnv("STAGE", "production");
    vi.stubEnv("CONNECTOR_RETURN_URL", DECLARED);
    expect(connector_return_url()).toBe(DECLARED);
  });

  test.each([
    ["blank", "   "],
    ["not a url", "not-a-url"],
    ["not http(s)", "ftp://staging.example/return"],
  ])(
    "a declaration that is %s falls back to the production url",
    (_case, value) => {
      expect(connector_return_url({ CONNECTOR_RETURN_URL: value })).toBe(
        PRODUCTION_RETURN_URL
      );
    }
  );
});

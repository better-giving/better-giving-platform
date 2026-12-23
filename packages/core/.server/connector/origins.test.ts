import { describe, expect, test } from "vitest";
import { origin_allowed } from "./origins";

describe("origin_allowed", () => {
  const env = {
    BASE_URL: "https://better.giving/app/",
    CONNECTOR_ORIGINS: " https://zap.example , , https://other.example:8443 ",
  };

  test("accepts the BASE_URL origin and a listed origin", () => {
    expect(origin_allowed("https://better.giving", env)).toBe(true);
    expect(origin_allowed("https://zap.example", env)).toBe(true);
    expect(origin_allowed("https://other.example:8443", env)).toBe(true);
  });

  test("rejects a different scheme, port, or host", () => {
    expect(origin_allowed("https://evil.example", env)).toBe(false);
    expect(origin_allowed("http://better.giving", env)).toBe(false);
    expect(origin_allowed("https://better.giving:444", env)).toBe(false);
    expect(origin_allowed("https://better.giving/app", env)).toBe(false);
  });

  test("a deployment's own host is not allowed by being a deployment", () => {
    const own = { BASE_URL: "https://better.giving" };
    expect(origin_allowed("https://evil.example", own)).toBe(false);
    expect(
      origin_allowed(
        "https://bg-platform-staging.angel-protocol.workers.dev",
        own
      )
    ).toBe(false);
    expect(origin_allowed("https://better.giving", own)).toBe(true);
  });
});

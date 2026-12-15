import { afterEach, describe, expect, test, vi } from "vitest";
import { origin_of } from "./flow";

afterEach(() => vi.unstubAllEnvs());

describe("origin_of", () => {
  test("a declared override puts the site at that origin", () => {
    vi.stubEnv(
      "HOSTED_SITE_ORIGIN_OVERRIDES",
      "demo=https://bg-standalone-demo.fly.dev, other=https://other.example"
    );
    expect(origin_of("demo")).toBe("https://bg-standalone-demo.fly.dev");
    expect(origin_of("other")).toBe("https://other.example");
  });

  test("with no declared match the site sits at its own host", () => {
    vi.stubEnv(
      "HOSTED_SITE_ORIGIN_OVERRIDES",
      "demo=https://bg-standalone-demo.fly.dev"
    );
    expect(origin_of("another")).toBe("https://another.better.giving");
    vi.stubEnv("HOSTED_SITE_ORIGIN_OVERRIDES", "");
    expect(origin_of("demo")).toBe("https://demo.better.giving");
  });

  // the overrides are the declared per-stage value, not a stage exception: a
  // production-labelled env reads them like any other
  test("a production STAGE no longer skips the declared overrides", () => {
    vi.stubEnv("STAGE", "production");
    vi.stubEnv(
      "HOSTED_SITE_ORIGIN_OVERRIDES",
      "demo=https://bg-standalone-demo.fly.dev"
    );
    expect(origin_of("demo")).toBe("https://bg-standalone-demo.fly.dev");
  });

  test("a pair that is not a label and an https origin is skipped", () => {
    vi.stubEnv(
      "HOSTED_SITE_ORIGIN_OVERRIDES",
      "demo=http://insecure.example,=https://no-label.example,other=https://ok.example"
    );
    expect(origin_of("demo")).toBe("https://demo.better.giving");
    expect(origin_of("other")).toBe("https://ok.example");
  });
});

import { describe, expect, test } from "vitest";
import { resolve_stage } from "./stages";

describe("resolve_stage", () => {
  test.each([
    [undefined, "staging"],
    ["", "staging"],
    ["staging", "staging"],
    ["test", "test"],
    ["production", "production"],
  ] as const)("maps %j to %s", (raw, expected) => {
    expect(resolve_stage(raw)).toBe(expected);
  });

  test.each(["preview", "prod", "development", "Staging"])(
    "throws on unrecognized CLOUDFLARE_ENV %j",
    (raw) => {
      expect(() => resolve_stage(raw)).toThrow("CLOUDFLARE_ENV");
    }
  );
});

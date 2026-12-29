import { describe, expect, test } from "vitest";
import { meta } from "./route";

describe("nonprofits.$slug meta", () => {
  test("returns empty array when slug does not match a known category", () => {
    expect(meta({ params: { slug: "unknown-category" } } as any)).toEqual([]);
  });

  test("returns page meta for a known category slug", () => {
    expect(meta({ params: { slug: "education" } } as any)).toContainEqual(
      expect.objectContaining({
        title: expect.stringContaining("Fundraising Platform for"),
      })
    );
  });
});

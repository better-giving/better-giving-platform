import { describe, expect, test } from "vitest";
import { partner_logos } from "#/pages/@sections/partners/logos";

describe("partner_logos", () => {
  test("omits non-member id 8 while keeping adjacent logos", () => {
    const logos = partner_logos(16);

    expect(logos.map((p) => p.id)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16,
    ]);
    expect(logos.some((p) => p.url.endsWith("/partners/8.webp"))).toBe(false);
    expect(logos.some((p) => p.url.endsWith("/partners/16.webp"))).toBe(true);
  });

  test("returns all logos when the range does not include an excluded id", () => {
    expect(partner_logos(5).map((p) => p.id)).toEqual([1, 2, 3, 4, 5]);
  });
});

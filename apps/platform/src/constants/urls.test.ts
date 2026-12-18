import { describe, expect, it } from "vitest";
import { static_url } from "./urls";

const ORIGIN = "https://cdn.better.giving";

describe("static_url", () => {
  it("serves an ordinary nested key from the static origin unchanged", () => {
    expect(static_url("partners/1.webp")).toBe(
      `${ORIGIN}/migrated/static/partners/1.webp`
    );
    expect(
      static_url("about-better-giving-HXqlfIWwctto66xyOTStih3rWj9Ajg")
    ).toBe(
      `${ORIGIN}/migrated/static/about-better-giving-HXqlfIWwctto66xyOTStih3rWj9Ajg`
    );
  });

  it("escapes the literal percent so the browser sends %2520 and %2526", () => {
    expect(static_url("F%20-%20Mental%20Health%20%26%20Crisis.webp")).toBe(
      `${ORIGIN}/migrated/static/F%2520-%2520Mental%2520Health%2520%2526%2520Crisis.webp`
    );
  });
});

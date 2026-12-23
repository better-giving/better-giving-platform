import { safeParse } from "valibot";
import { describe, expect, it } from "vitest";
import { link_from_name } from "./link";
import { campaign_slug } from "./schema";

describe("link_from_name", () => {
  it("lowercases and joins words with a hyphen", () => {
    expect(link_from_name("Winter Coat Drive")).toBe("winter-coat-drive");
  });

  it("drops characters a link segment cannot hold", () => {
    expect(link_from_name("Kids' Books & Toys!")).toBe("kids-books-toys");
  });

  it("returns a value the slug schema accepts", () => {
    for (const name of [
      "  ..Spring.. Gala  ",
      // the cut leaves a dot at the end, which the schema refuses
      `${"a".repeat(44)}.org drive`,
      "Año Nuevo 2027",
    ]) {
      const out = link_from_name(name);
      expect(safeParse(campaign_slug, out).success, out).toBe(true);
    }
  });

  it("cuts at 45 characters", () => {
    expect(link_from_name("a".repeat(70))).toBe("a".repeat(45));
  });

  it("is empty for a name with nothing usable", () => {
    expect(link_from_name("  !!  ")).toBe("");
  });
});

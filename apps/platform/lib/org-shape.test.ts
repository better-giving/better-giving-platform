import { describe, expect, test } from "vitest";
import {
  type IOrgShape,
  items_total,
  kinds_total,
  normalize_layout,
  ROW_MAX,
  retired_name,
  STORY_SHORT_MAX,
  threshold_layout,
} from "./org-shape";

const shape = (over: Partial<IOrgShape> = {}): IOrgShape => ({
  story_chars: 0,
  tagline_chars: 0,
  name_chars: 10,
  has_banner: false,
  has_logo: false,
  campaigns: 0,
  supporters: 0,
  programs: 0,
  videos: 0,
  ...over,
});

describe("threshold_layout", () => {
  test.each([
    ["intro", "no story and no items", {}],
    [
      "cover",
      "a short story and one row of items",
      { story_chars: 200, campaigns: 2 },
    ],
    [
      "article",
      "a long story and one row of items",
      { story_chars: 900, programs: 1 },
    ],
    [
      "hub",
      "a short story and items past one row",
      { story_chars: 200, campaigns: 5 },
    ],
    [
      "hub",
      "a long story and items past one row",
      { story_chars: 900, videos: 4 },
    ],
  ] as const)("picks %s for %s", (layout, _, over) => {
    expect(threshold_layout(shape(over))).toBe(layout);
  });

  test("a story of 320 characters is short, 321 is long", () => {
    expect(
      threshold_layout(shape({ story_chars: STORY_SHORT_MAX, campaigns: 1 }))
    ).toBe("cover");
    expect(
      threshold_layout(
        shape({ story_chars: STORY_SHORT_MAX + 1, campaigns: 1 })
      )
    ).toBe("article");
    // with no items either, a story is never intro
    expect(threshold_layout(shape({ story_chars: STORY_SHORT_MAX }))).toBe(
      "cover"
    );
    expect(threshold_layout(shape({ story_chars: STORY_SHORT_MAX + 1 }))).toBe(
      "article"
    );
  });

  test("three items fit one row, the fourth makes a hub", () => {
    const at = (n: number) => shape({ story_chars: 900, campaigns: n });
    expect(threshold_layout(at(ROW_MAX))).toBe("article");
    expect(threshold_layout(at(ROW_MAX + 1))).toBe("hub");
  });

  test("a tagline alone does not lift an empty page out of intro", () => {
    expect(threshold_layout(shape({ tagline_chars: 80 }))).toBe("intro");
  });

  test("one item, or one character of story, is enough for a cover", () => {
    expect(threshold_layout(shape({ programs: 1 }))).toBe("cover");
    expect(threshold_layout(shape({ story_chars: 1 }))).toBe("cover");
  });

  test("a hub takes no story at all", () => {
    expect(threshold_layout(shape({ story_chars: 0, campaigns: 4 }))).toBe(
      "hub"
    );
  });

  test("campaigns and supporter campaigns are one kind, the items add up", () => {
    const three = shape({ campaigns: 1, supporters: 1, programs: 1 });
    expect(items_total(three)).toBe(3);
    expect(threshold_layout(three)).toBe("cover");
    expect(threshold_layout({ ...three, videos: 1 })).toBe("hub");
    // two campaigns and two supporter campaigns are four items, one kind
    const four = shape({ campaigns: 2, supporters: 2 });
    expect(threshold_layout(four)).toBe("hub");
    expect(kinds_total(four)).toBe(1);
  });

  test("name length, banner and logo never pick a layout", () => {
    const base = shape({ story_chars: 100, campaigns: 1 });
    expect(
      threshold_layout({
        ...base,
        name_chars: 200,
        has_banner: true,
        has_logo: true,
      })
    ).toBe(threshold_layout(base));
  });
});

describe("kinds_total", () => {
  test("counts campaigns with supporter campaigns once, then programs, then videos", () => {
    expect(kinds_total(shape())).toBe(0);
    expect(kinds_total(shape({ supporters: 3 }))).toBe(1);
    expect(kinds_total(shape({ campaigns: 2, supporters: 3 }))).toBe(1);
    expect(kinds_total(shape({ campaigns: 1, programs: 1 }))).toBe(2);
    expect(kinds_total(shape({ supporters: 1, programs: 1, videos: 1 }))).toBe(
      3
    );
  });
});

describe("retired_name", () => {
  test("a hub with a long story is the old feature, a short one the old hub", () => {
    expect(retired_name("hub", STORY_SHORT_MAX + 1)).toBe("feature");
    expect(retired_name("hub", STORY_SHORT_MAX)).toBe("hub");
    expect(normalize_layout(retired_name("hub", 900))).toBe("hub");
  });

  test.each([
    ["intro", "card"],
    ["cover", "poster"],
    ["article", "letter"],
    ["hub", "hub"],
  ] as const)(
    "%s goes to a build from before the four layouts as %s",
    (layout, old) => {
      expect(retired_name(layout)).toBe(old);
      // and the old name comes back to the same layout
      expect(normalize_layout(retired_name(layout))).toBe(layout);
    }
  );
});

describe("normalize_layout", () => {
  test.each([
    ["poster", "cover"],
    ["letter", "article"],
    ["feature", "hub"],
    ["card", "intro"],
    ["intro", "intro"],
    ["cover", "cover"],
    ["article", "article"],
    ["hub", "hub"],
  ])("%s lands on %s", (stored, layout) => {
    expect(normalize_layout(stored)).toBe(layout);
  });

  test("an unknown value or a non-string is null, never a layout", () => {
    expect(normalize_layout("sidebar")).toBeNull();
    expect(normalize_layout("constructor")).toBeNull();
    expect(normalize_layout(undefined)).toBeNull();
    expect(normalize_layout(3)).toBeNull();
  });
});

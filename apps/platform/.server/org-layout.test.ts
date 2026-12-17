import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IOrgShape } from "@/org-shape";

const clef_choice = vi.hoisted(() => vi.fn());
vi.mock("./clef", () => ({ clef_choice }));

const { make_layout_picker } = await import("./org-layout");

/** short story, one row: the thresholds say cover */
const shape: IOrgShape = {
  story_chars: 120,
  tagline_chars: 40,
  name_chars: 18,
  has_banner: true,
  has_logo: false,
  campaigns: 1,
  supporters: 0,
  programs: 2,
  videos: 0,
};

describe("pick_layout", () => {
  let pick_layout: ReturnType<typeof make_layout_picker>;
  beforeEach(() => {
    clef_choice.mockReset();
    pick_layout = make_layout_picker();
  });

  it("takes Clef's layout over the thresholds", async () => {
    clef_choice.mockResolvedValueOnce("hub");

    expect(await pick_layout(shape)).toEqual({ layout: "hub", by: "clef" });
  });

  it("falls back to the thresholds when Clef has no answer", async () => {
    clef_choice.mockResolvedValueOnce(null);

    expect(await pick_layout(shape)).toEqual({
      layout: "cover",
      by: "threshold",
    });
  });

  it.each([
    ["poster", "cover"],
    ["letter", "article"],
    ["feature", "hub"],
    ["card", "intro"],
  ])(
    "maps a retired %s answer to %s, fresh and kept",
    async (old, now_layout) => {
      clef_choice.mockResolvedValueOnce(old);
      const empty = { ...shape, story_chars: 0, campaigns: 0, programs: 0 };
      const sized = old === "card" ? empty : shape;

      expect(await pick_layout(sized)).toEqual({
        layout: now_layout,
        by: "clef",
      });
      // the second render is the kept answer: no second question
      expect(await pick_layout(sized)).toEqual({
        layout: now_layout,
        by: "clef",
      });
      expect(clef_choice).toHaveBeenCalledOnce();
    }
  );

  it("takes intro from Clef for an org with no story and no items", async () => {
    clef_choice.mockResolvedValueOnce("intro");
    const empty = { ...shape, story_chars: 0, campaigns: 0, programs: 0 };

    expect(await pick_layout(empty)).toEqual({ layout: "intro", by: "clef" });
  });

  it("refuses intro for an org with a story, which intro has no room for, and keeps nothing", async () => {
    clef_choice.mockResolvedValueOnce("intro").mockResolvedValueOnce("article");

    expect(await pick_layout(shape)).toEqual({
      layout: "cover",
      by: "threshold",
    });
    expect(await pick_layout(shape)).toEqual({
      layout: "article",
      by: "clef",
    });
  });

  it("refuses intro for an org with items but no story", async () => {
    clef_choice.mockResolvedValueOnce("intro");
    const items_only = { ...shape, story_chars: 0 };

    expect(await pick_layout(items_only)).toEqual({
      layout: "cover",
      by: "threshold",
    });
  });

  it("sends Clef the measures alone, asking for one of the four layouts", async () => {
    clef_choice.mockResolvedValueOnce(null);

    await pick_layout(shape);

    const [state, question] = clef_choice.mock.calls[0]!;
    expect(state).toEqual({ ...shape });
    expect(Object.keys(question.criteria).sort()).toEqual([
      "article",
      "cover",
      "hub",
      "intro",
    ]);
  });
});

describe("pick_layout memo", () => {
  beforeEach(() => clef_choice.mockReset());

  it("asks Clef once per shape, whatever its key order, and keeps the answer", async () => {
    const pick_layout = make_layout_picker();
    clef_choice.mockResolvedValueOnce("hub");

    const reordered = Object.fromEntries(
      Object.entries(shape).reverse()
    ) as unknown as IOrgShape;

    expect(await pick_layout(shape)).toEqual({ layout: "hub", by: "clef" });
    expect(await pick_layout(reordered)).toEqual({
      layout: "hub",
      by: "clef",
    });
    expect(clef_choice).toHaveBeenCalledOnce();
  });

  it("gives overlapping renders of one shape a single question and answer", async () => {
    const pick_layout = make_layout_picker();
    let answer!: (v: string) => void;
    clef_choice
      .mockReturnValueOnce(new Promise((r) => (answer = r)))
      .mockResolvedValueOnce("article");

    const first = pick_layout(shape);
    const second = pick_layout(shape);
    answer("hub");

    expect(await first).toEqual({ layout: "hub", by: "clef" });
    expect(await second).toEqual({ layout: "hub", by: "clef" });
    expect(clef_choice).toHaveBeenCalledOnce();
  });

  it("keeps no fallback, so the next render asks Clef again", async () => {
    const pick_layout = make_layout_picker();
    clef_choice.mockResolvedValueOnce(null).mockResolvedValueOnce("hub");

    expect(await pick_layout(shape)).toEqual({
      layout: "cover",
      by: "threshold",
    });
    expect(await pick_layout(shape)).toEqual({ layout: "hub", by: "clef" });
    expect(await pick_layout(shape)).toEqual({ layout: "hub", by: "clef" });
    expect(clef_choice).toHaveBeenCalledTimes(2);
  });

  it("asks Clef again once a kept answer is past its ttl", async () => {
    let t = 0;
    const pick_layout = make_layout_picker({ ttl_ms: 1000, now: () => t });
    clef_choice.mockResolvedValueOnce("hub").mockResolvedValueOnce("article");

    await pick_layout(shape);
    t = 999;
    expect((await pick_layout(shape)).layout).toBe("hub");
    t = 1000;
    expect((await pick_layout(shape)).layout).toBe("article");
    expect(clef_choice).toHaveBeenCalledTimes(2);
  });

  it("keeps at most `max` shapes, dropping the oldest first", async () => {
    const pick_layout = make_layout_picker({ max: 2 });
    clef_choice.mockResolvedValue("hub");
    const sized = (programs: number) => ({ ...shape, programs });

    await pick_layout(sized(1));
    await pick_layout(sized(2));
    await pick_layout(sized(3));
    expect(clef_choice).toHaveBeenCalledTimes(3);

    // 2 and 3 are kept; 1 was dropped for 3
    await pick_layout(sized(2));
    await pick_layout(sized(3));
    expect(clef_choice).toHaveBeenCalledTimes(3);
    await pick_layout(sized(1));
    expect(clef_choice).toHaveBeenCalledTimes(4);
  });
});

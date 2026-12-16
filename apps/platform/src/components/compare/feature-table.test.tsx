import { afterEach, describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { FeatureTable } from "./feature-table";

const rows = [
  {
    feature: "Platform fee",
    better_giving: "None",
    better_giving_sources: [],
    competitor: "Optional tip",
    competitor_sources: [],
    core: true,
  },
  {
    feature: "Payouts",
    better_giving: "Weekly",
    better_giving_sources: [],
    competitor: "Daily",
    competitor_sources: [],
    core: false,
  },
];

const render_table = () =>
  render(
    <FeatureTable competitor="Givebutter" rows={rows} numbers={new Map()} />
  );

const border_top = (el: Element) => getComputedStyle(el).borderTopWidth;

afterEach(reset_viewport);

describe("FeatureTable", () => {
  test("the extra rows open under a column-group header, not a value cell", async () => {
    const screen = await render_table();
    const header = screen.getByText("More on Givebutter", { exact: true });
    await expect.element(header).toHaveAttribute("scope", "colgroup");
    expect(header.element().tagName).toBe("TH");
  });

  test.each([375, 1440])(
    "at %i it keeps its three columns and dividers, and the page does not scroll sideways",
    async (width) => {
      await page.viewport(width, 800);
      const screen = await render_table();
      for (const name of ["Feature", "Better Giving", "Givebutter"]) {
        await expect
          .element(screen.getByRole("columnheader", { name, exact: true }))
          .toBeVisible();
      }
      for (const [name, min] of [
        ["Feature", 144],
        ["Better Giving", 240],
        ["Givebutter", 240],
      ] as const) {
        const header = screen.getByRole("columnheader", { name, exact: true });
        expect(header.element().clientWidth).toBeGreaterThanOrEqual(min);
      }
      const feature = screen.getByRole("rowheader", { name: "Platform fee" });
      const ours = screen.getByRole("cell", { name: "None", exact: true });
      const theirs = screen.getByRole("cell", {
        name: "Optional tip",
        exact: true,
      });
      const top = (el: Element) => el.getBoundingClientRect().top;
      expect(top(ours.element())).toBe(top(feature.element()));
      expect(top(theirs.element())).toBe(top(feature.element()));
      expect(border_top(ours.element())).toBe("1px");

      const wrap = screen.container.querySelector(".table-scroll")!;
      expect(wrap.scrollWidth > wrap.clientWidth).toBe(width === 375);
      const root = document.documentElement;
      expect(root.scrollWidth).toBe(root.clientWidth);
    }
  );
});

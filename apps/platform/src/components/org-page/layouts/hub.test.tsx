import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import {
  give,
  many,
  message,
  npo,
  org_layout,
  program,
  prose,
  story,
  supporter_fund,
  video,
} from "#/__tests__/fixtures/org-layout";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { STORY_SHORT_MAX } from "@/org-shape";
import type { INpoPublic } from "$/pg/queries/npo";
import { Hub } from "./hub";
import type { IOrgLayout } from "./types";

vi.mock("#/hooks/use-user", () => ({
  use_user: () => ({ user: null, toggle_bookmark: vi.fn() }),
}));

afterEach(async () => {
  await cleanup();
  await reset_viewport();
});

/** 9 campaigns (a featured supporter campaign first), 3 programs and 2
 * videos, unless told otherwise */
const LISTS: Partial<IOrgLayout> = {
  give: [supporter_fund(1), ...many(give, 8)],
  programs: many(program, 3),
  videos: many(video, 2),
};

function mount(o: Partial<IOrgLayout> = {}, n: Partial<INpoPublic> = {}) {
  const props = org_layout({ ...LISTS, ...o, npo: npo({ image: null, ...n }) });
  const Stub = createRoutesStub([
    { path: "/", Component: () => <Hub {...props} /> },
  ]);
  return render(<Stub initialEntries={["/"]} />);
}

describe("Hub", () => {
  test("three kinds bring the jump bar: one entry per section with its count, linking to it", async () => {
    await page.viewport(1440, 900);
    const screen = await mount();
    const bar = screen.getByRole("navigation", { name: "On this page" });
    await expect.element(bar).toBeVisible();
    const links = bar.getByRole("link").elements();
    expect(links.map((a) => a.textContent)).toEqual([
      "Campaigns9",
      "Programs3",
      "Videos2",
    ]);
    for (const a of links) {
      const target = document.getElementById(
        (a as HTMLAnchorElement).hash.slice(1)
      );
      expect(target?.tagName).toBe("SECTION");
    }
  });

  test.each([1440, 375])(
    "the jump bar marks the first kind current, the others neutral and regular-size, and fits at %i with no scrollbar",
    async (width) => {
      await page.viewport(width, 900);
      const screen = await mount();
      const bar = screen.getByRole("navigation", { name: "On this page" });
      await expect.element(bar).toBeVisible();
      const [first, ...rest] = bar.getByRole("link").elements();
      await expect
        .poll(() => first.getAttribute("aria-current"))
        .toBe("location");
      const ink = (el: Element) => getComputedStyle(el).color;
      const css = (el: Element) => getComputedStyle(el);
      // the current one is darker and underlined by 2px; the rest are neutral
      expect(css(first).borderBottomWidth).toBe("2px");
      for (const a of rest) {
        expect(a.getAttribute("aria-current")).toBeNull();
        expect(css(a).borderBottomColor).toBe("rgba(0, 0, 0, 0)");
        expect(ink(a)).not.toBe(ink(first));
        expect(css(a).fontSize).toBe(css(first).fontSize);
      }
      // three kinds fit: nothing to scroll
      const row = first.closest("ul") as HTMLElement;
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    }
  );

  test("two kinds have no jump bar", async () => {
    const screen = await mount({ videos: [] });
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toBeVisible();
    expect(
      screen.getByRole("navigation", { name: "On this page" }).query()
    ).toBeNull();
  });

  test("one Campaigns section holds the supporter campaigns, in the order given, each kind showing its first 3", async () => {
    await page.viewport(1440, 900);
    const screen = await mount();
    const headings = screen
      .getByRole("heading", { level: 2 })
      .elements()
      .map((h) => h.textContent);
    expect(headings).toEqual(["Campaigns", "Programs", "Videos"]);
    const campaigns = screen.getByRole("region", { name: "Campaigns" });
    const titles = campaigns
      .getByRole("heading", { level: 3 })
      .elements()
      .filter((h) => h.checkVisibility())
      .map((h) => h.textContent);
    expect(titles).toEqual(["Read-a-thon 1", "Clean water 1", "Clean water 2"]);
    await expect
      .element(campaigns.getByRole("button", { name: "See all 9" }))
      .toBeVisible();
    // three programs fit their row: no reveal
    const programs = screen.getByRole("region", { name: "Programs" });
    expect(programs.getByRole("button").query()).toBeNull();
  });

  /** the cut's box while closed, and the line height its lines are counted in */
  async function teaser(screen: Awaited<ReturnType<typeof mount>>) {
    const more = screen.getByRole("button", { name: "Read the full story" });
    await expect.element(more).toHaveAttribute("aria-expanded", "false");
    const box = document.getElementById(
      more.element().getAttribute("aria-controls") as string
    ) as HTMLElement;
    const line = Number.parseFloat(getComputedStyle(box).lineHeight);
    return { more, box, line };
  }

  test.each([
    [1440, 3],
    [375, 4],
  ])(
    'a story past the short length shows exactly the first lines at %i (%i), ending in an ellipsis, with "Read the full story"',
    async (width, lines) => {
      await page.viewport(width, 900);
      const screen = await mount(
        {},
        { overview_pt: story(prose(STORY_SHORT_MAX + 400)) }
      );
      const { more, box, line } = await teaser(screen);
      await expect
        .poll(() => Math.round(box.getBoundingClientRect().height / line))
        .toBe(lines);
      const style = getComputedStyle(box);
      // line-clamp: an ellipsis and no fade
      expect(style.webkitLineClamp).toBe(String(lines));
      expect(style.overflow).toBe("hidden");
      expect(box.querySelector("[aria-hidden]")).toBeNull();
      await more.click();
      await expect
        .poll(() => document.querySelectorAll("p").length)
        .toBeGreaterThan(0);
      await expect
        .element(screen.getByRole("button", { name: "Show less" }))
        .toBeVisible();
    }
  );

  test.each([
    [1440, 3],
    [375, 4],
  ])(
    "a short first paragraph still fills the %i-wide cut: the gap between paragraphs eats no line",
    async (width, lines) => {
      await page.viewport(width, 900);
      // each paragraph alone is shorter than the cut, together they are past it
      const screen = await mount(
        {},
        {
          overview_pt: story(
            "Open Doors started in 2011 with one folding table.",
            prose(STORY_SHORT_MAX + 200),
            prose(200)
          ),
        }
      );
      const { box, line } = await teaser(screen);
      await expect
        .poll(() => Math.round(box.getBoundingClientRect().height / line))
        .toBe(lines);
    }
  );

  test("a short story shows whole, with no button", async () => {
    const screen = await mount(
      {},
      { overview_pt: story(prose(STORY_SHORT_MAX)) }
    );
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toBeVisible();
    expect(
      screen.getByRole("button", { name: "Read the full story" }).query()
    ).toBeNull();
  });

  test("a list that failed keeps its section, its line and its jump entry, with no count", async () => {
    const screen = await mount({
      programs: [],
      failed: { give: false, programs: true, videos: false },
      // the shape still counts three kinds, as the loader measured them
      shape: { programs: 3 } as IOrgLayout["shape"],
    });
    const section = screen.getByRole("region", { name: "Programs" });
    await expect
      .element(
        section.getByText(
          "We couldn't load this nonprofit's programs right now. Please try again later."
        )
      )
      .toBeVisible();
    const entry = screen
      .getByRole("navigation", { name: "On this page" })
      .getByRole("link", { name: "Programs" });
    await expect.element(entry).toBeVisible();
    expect(entry.element().textContent).toBe("Programs");
  });

  test("donors' words follow the sections", async () => {
    const screen = await mount({ messages: [message(1)] });
    const words = screen.getByRole("region", { name: "Words from donors" });
    await expect.element(words).toBeVisible();
    const videos = screen.getByRole("region", { name: "Videos" }).element();
    expect(
      videos.compareDocumentPosition(words.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  test("on a phone the mark sits over the name, and Donate spans the page between its gutters", async () => {
    await page.viewport(375, 812);
    const screen = await mount();
    const h1 = screen.getByRole("heading", { level: 1 });
    await expect.element(h1).toBeVisible();
    const mark = screen.container.querySelector(
      "main [data-monogram]"
    ) as HTMLElement;
    expect(mark.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      h1.element().getBoundingClientRect().top
    );
    const donate = screen
      .getByRole("link", { name: "Donate" })
      .elements()
      .find((a) => a.closest("main")) as HTMLElement;
    const d = donate.getBoundingClientRect();
    expect(d.left).toBeCloseTo(20, 0);
    expect(d.right).toBeCloseTo(355, 0);
  });
});

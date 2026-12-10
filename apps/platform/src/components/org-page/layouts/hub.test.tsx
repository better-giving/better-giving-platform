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
import { type IOrgShape, STORY_SHORT_MAX } from "@/org-shape";
import type { INpoPublic } from "$/pg/queries/npo";
import { Hub } from "./hub";
import type { IOrgLayout } from "./types";

vi.mock("#/hooks/use-user", () => ({
  use_user: () => ({ user: null, toggle_bookmark: vi.fn() }),
}));

afterEach(async () => {
  await cleanup();
  window.scrollTo(0, 0);
  await reset_viewport();
});

/** a closing paragraph that only the open story shows on its own */
const LAST_PARAGRAPH = "The last paragraph of the story, said plainly.";

/** a design token's computed colour, read off a probe */
function token(name: string): string {
  const probe = document.createElement("span");
  probe.style.color = `var(${name})`;
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

/** 9 campaigns (a featured supporter campaign first), 3 programs and 2
 * videos, unless told otherwise */
const LISTS: Partial<IOrgLayout> = {
  give: [supporter_fund(1), ...many(give, 8)],
  programs: many(program, 3),
  videos: many(video, 2),
};

/** the page's props, with the lists above; a shape given part-way changes
 * one size and keeps the measure for the rest */
function mount(
  o: Partial<Omit<IOrgLayout, "shape">> & { shape?: Partial<IOrgShape> } = {},
  n: Partial<INpoPublic> = {}
) {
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
      const css = (el: Element) => getComputedStyle(el);
      // the current one is gray-12 with a 2px primary underline; the rest are
      // gray-11 with a 2px clear one, so nothing shifts when the current moves
      expect(css(first).color).toBe(token("--gray-12"));
      expect(css(first).borderBottomColor).toBe(token("--primary"));
      for (const a of [first, ...rest]) {
        expect(css(a).borderBottomWidth).toBe("2px");
        expect(css(a).fontSize).toBe(css(first).fontSize);
      }
      for (const a of rest) {
        expect(a.getAttribute("aria-current")).toBeNull();
        expect(css(a).color).toBe(token("--gray-11"));
        expect(css(a).borderBottomColor).toBe("rgba(0, 0, 0, 0)");
      }
      // three kinds fit: nothing to scroll, and the scrollbar stays hidden if
      // more ever overflow
      const row = first.closest("ul") as HTMLElement;
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
      expect(css(row).scrollbarWidth).toBe("none");
    }
  );

  test.each([1440, 375])(
    "at %i the current entry follows the section being read, with the bar pinned flush under the page header",
    async (width) => {
      await page.viewport(width, 900);
      const screen = await mount();
      const bar = screen.getByRole("navigation", { name: "On this page" });
      const links = bar.getByRole("link").elements();
      const current = () =>
        links
          .filter((a) => a.getAttribute("aria-current") === "location")
          .map((a) => a.textContent);
      await expect.poll(current).toEqual(["Campaigns9"]);

      document.getElementById("programs")?.scrollIntoView();
      await expect.poll(current).toEqual(["Programs3"]);
      // pinned: its top is the page header's foot, with no strip between them
      const header = document.querySelector("header") as HTMLElement;
      expect(bar.element().getBoundingClientRect().top).toBeCloseTo(
        header.getBoundingClientRect().bottom,
        0
      );

      document.getElementById("videos")?.scrollIntoView();
      await expect.poll(current).toEqual(["Videos2"]);

      window.scrollTo(0, 0);
      await expect.poll(current).toEqual(["Campaigns9"]);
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
    'at %i wide a story past the short length shows %i lines, ending in an ellipsis, with "Read the full story"',
    async (width, lines) => {
      await page.viewport(width, 900);
      const screen = await mount(
        {},
        { overview_pt: story(prose(STORY_SHORT_MAX + 400), LAST_PARAGRAPH) }
      );
      const { more, box, line } = await teaser(screen);
      await expect
        .poll(() => Math.round(box.getBoundingClientRect().height / line))
        .toBe(lines);
      const style = getComputedStyle(box);
      // line-clamp: the cut ends in an ellipsis
      expect(style.webkitLineClamp).toBe(String(lines));
      expect(style.overflow).toBe("hidden");
      // no fade over the cut, beside the text or in it
      expect(box.parentElement?.querySelector("[aria-hidden]")).toBeNull();
      await more.click();
      // the rich text opens whole: its last paragraph stands alone
      await expect
        .element(screen.getByText(LAST_PARAGRAPH, { exact: true }))
        .toBeVisible();
      expect(box.isConnected).toBe(false);
      await screen.getByRole("button", { name: "Show less" }).click();
      await expect
        .element(screen.getByRole("button", { name: "Read the full story" }))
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

  /** a story with a link in it, as stored portable text */
  const LINKED = JSON.stringify([
    {
      _type: "block",
      _key: "l1",
      style: "normal",
      markDefs: [
        { _type: "link", _key: "k1", href: "https://example.org/reading" },
      ],
      children: [
        { _type: "span", _key: "s1", text: "Read our ", marks: [] },
        { _type: "span", _key: "s2", text: "annual report", marks: ["k1"] },
        { _type: "span", _key: "s3", text: " to see the year.", marks: [] },
      ],
    },
  ]);

  test("text that fits its lines shows as the rich story: its links stay links, and there is no button", async () => {
    await page.viewport(1440, 900);
    // the shape says a long story (so Hub offers the cut), the text itself is two lines
    const screen = await mount(
      { shape: { story_chars: STORY_SHORT_MAX + 1 } },
      { overview_pt: LINKED }
    );
    const link = screen.getByRole("link", { name: "annual report" });
    await expect.element(link).toBeVisible();
    expect(link.element().tagName).toBe("A");
    expect(link.element()).toHaveAttribute(
      "href",
      "https://example.org/reading"
    );
    expect(
      screen.getByRole("button", { name: "Read the full story" }).query()
    ).toBeNull();
    // one visible body: the measuring copy is hidden from view and from readers
    expect(screen.getByText("annual report").elements()).toHaveLength(2);
    const hidden = screen.container.querySelector("p[aria-hidden='true']");
    expect(hidden).not.toBeNull();
    expect(getComputedStyle(hidden as Element).visibility).toBe("hidden");
  });

  test("text that runs past the cut keeps the teaser and its button, with the link only in the opened story", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(
      {},
      {
        overview_pt: JSON.stringify([
          ...JSON.parse(story(prose(STORY_SHORT_MAX + 400))),
          ...JSON.parse(LINKED),
        ]),
      }
    );
    const more = screen.getByRole("button", { name: "Read the full story" });
    await expect.element(more).toBeVisible();
    expect(
      screen.getByRole("link", { name: "annual report" }).query()
    ).toBeNull();
    await more.click();
    await expect
      .element(screen.getByRole("link", { name: "annual report" }))
      .toBeVisible();
  });

  test.each([
    [320, "whole, with no button"],
    [321, 'cut to its first lines behind "Read the full story"'],
  ])("at 375 a story of %i characters is %s", async (chars, _) => {
    await page.viewport(375, 812);
    const screen = await mount({}, { overview_pt: story(prose(chars)) });
    const text = screen.getByText(prose(chars), { exact: true });
    const more = screen.getByRole("button", { name: "Read the full story" });
    if (chars > 320) {
      await expect.element(more).toHaveAttribute("aria-expanded", "false");
      expect(getComputedStyle(text.element()).webkitLineClamp).toBe("4");
    } else {
      // more than the 4 lines a cut keeps, so only the length rule can say whole
      const line = Number.parseFloat(
        getComputedStyle(text.element()).lineHeight
      );
      await expect
        .poll(() => text.element().getBoundingClientRect().height)
        .toBeGreaterThan(4 * line);
      expect(more.query()).toBeNull();
    }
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

  test.each([1440, 375])(
    "at %i the hero has no logo and no indent: the name starts at the header logo's left edge",
    async (width) => {
      await page.viewport(width, 900);
      const screen = await mount();
      const h1 = screen.getByRole("heading", { level: 1 });
      await expect.element(h1).toBeVisible();
      expect(screen.container.querySelector("main [data-monogram]")).toBeNull();
      const logo = screen
        .getByRole("banner")
        .getByRole("link", { name: /, home$/ })
        .element();
      expect(h1.element().getBoundingClientRect().left).toBeCloseTo(
        logo.getBoundingClientRect().left,
        0
      );
    }
  );

  test("on a phone Donate spans the page between its gutters", async () => {
    await page.viewport(375, 812);
    const screen = await mount();
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toBeVisible();
    const donate = screen
      .getByRole("link", { name: "Donate" })
      .elements()
      .find((a) => a.closest("main")) as HTMLElement;
    const d = donate.getBoundingClientRect();
    expect(d.left).toBeCloseTo(20, 0);
    expect(d.right).toBeCloseTo(355, 0);
  });
});

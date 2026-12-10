import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { BANNER } from "#/__tests__/fixtures/layout-dom";
import {
  give,
  message,
  npo,
  org_layout,
  prose,
  story,
} from "#/__tests__/fixtures/org-layout";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import type { INpoPublic } from "$/pg/queries/npo";
import { Article } from "./article";
import type { IOrgLayout } from "./types";

vi.mock("#/hooks/use-user", () => ({
  use_user: () => ({ user: null, toggle_bookmark: vi.fn() }),
}));

afterEach(async () => {
  await cleanup();
  await reset_viewport();
});

const LEAD =
  "When Grace Atuhaire started tutoring at the Kasese library in 2014, nine of the thirty adults in her room could read a full sentence. By June, twenty-six could.";
const BODY = [
  "That year became our method. A trained tutor sits beside each learner twice a week, for a whole year, with books in the languages the learners speak at home.",
  "We now work in eleven libraries. Our tutors are hired from the communities they serve, and most of them were once the learners we taught.",
  "Every gift buys tutor hours, books, and the training that keeps both coming. None of it is spent on anything a learner will not touch.",
];

/** a story under the clamp, no banner, unless told otherwise */
function mount(o: Partial<IOrgLayout> = {}, n: Partial<INpoPublic> = {}) {
  const props = org_layout({
    ...o,
    npo: npo({ image: null, overview_pt: story(LEAD, ...BODY), ...n }),
  });
  const Stub = createRoutesStub([
    { path: "/", Component: () => <Article {...props} /> },
  ]);
  return render(<Stub initialEntries={["/"]} />);
}

const size = (el: Element) => Number.parseFloat(getComputedStyle(el).fontSize);

describe("Article", () => {
  test.each([1440, 375])(
    "at %i the content starts at the page's left edge, where the header's logo starts, not centered",
    async (width) => {
      await page.viewport(width, 900);
      const screen = await mount();
      const h1 = screen.getByRole("heading", { level: 1 });
      await expect.element(h1).toBeVisible();
      const logo = screen
        .getByRole("banner")
        .getByRole("link", { name: /, home$/ })
        .element()
        .getBoundingClientRect();
      const left = (el: Element) => el.getBoundingClientRect().left;
      expect(left(h1.element())).toBeCloseTo(logo.left, 0);
      const story = screen.getByText(LEAD, { exact: true }).element();
      expect(left(story)).toBeCloseTo(logo.left, 0);
    }
  );

  test("the story keeps a 720px reading measure at 1440, left-aligned", async () => {
    await page.viewport(1440, 900);
    const screen = await mount();
    const story = screen.getByText(LEAD, { exact: true }).element();
    await expect
      .poll(() => story.getBoundingClientRect().width)
      .toBeLessThanOrEqual(720);
    const h1 = screen.getByRole("heading", { level: 1 }).element();
    expect(story.getBoundingClientRect().left).toBeCloseTo(
      h1.getBoundingClientRect().left,
      0
    );
  });

  test("the story's first paragraph is the lead, a size up from the rest, at the same weight", async () => {
    const screen = await mount();
    const lead = screen.getByText(LEAD, { exact: true }).element();
    const next = screen.getByText(BODY[0], { exact: true }).element();
    expect(size(lead)).toBeGreaterThan(size(next));
    expect(getComputedStyle(lead).fontWeight).toBe(
      getComputedStyle(next).fontWeight
    );
  });

  test.each([
    [1200, "whole, with no button"],
    [1201, 'cut behind "Read the full story"'],
  ])("at 375 a story of %i characters is %s", async (chars, _) => {
    await page.viewport(375, 812);
    const screen = await mount({}, { overview_pt: story(prose(chars)) });
    const text = screen.getByText(prose(chars), { exact: true });
    // tall enough that only the length rule, not the measured box, can say whole
    await expect
      .poll(() => text.element().getBoundingClientRect().height)
      .toBeGreaterThan(480);
    const more = screen.getByRole("button", { name: "Read the full story" });
    if (chars > 1200) {
      await expect.element(more).toHaveAttribute("aria-expanded", "false");
    } else {
      expect(more.query()).toBeNull();
    }
  });

  test('a story past the clamp is cut behind "Read the full story", which opens it', async () => {
    await page.viewport(1440, 900);
    const tail = "The last line of a very long story.";
    const screen = await mount(
      {},
      { overview_pt: story(prose(1300), prose(600), tail) }
    );
    const more = screen.getByRole("button", { name: "Read the full story" });
    await expect.element(more).toHaveAttribute("aria-expanded", "false");
    const end = screen.getByText(tail, { exact: true }).element();
    const box = document.getElementById(
      more.element().getAttribute("aria-controls") as string
    ) as HTMLElement;
    expect(end.getBoundingClientRect().top).toBeGreaterThan(
      box.getBoundingClientRect().bottom
    );
    await more.click();
    await expect
      .element(screen.getByRole("button", { name: "Show less" }))
      .toHaveAttribute("aria-expanded", "true");
    await expect
      .poll(
        () =>
          end.getBoundingClientRect().bottom <=
          box.getBoundingClientRect().bottom + 1
      )
      .toBe(true);
  });

  test("a banner is a figure in the column; with none there is no img and no figure", async () => {
    const banner = await mount({}, { image: BANNER });
    const figure = banner.container.querySelector("main figure");
    await expect.poll(() => figure?.querySelector("img")).not.toBeNull();
    await cleanup();

    const bare = await mount();
    await expect.element(bare.getByRole("heading", { level: 1 })).toBeVisible();
    expect(bare.container.querySelector("main img")).toBeNull();
    expect(bare.container.querySelector("main figure")).toBeNull();
  });

  test("one item is a lone feature card under Ways to help, and the donors' words follow it", async () => {
    await page.viewport(1440, 900);
    const screen = await mount({ give: [give(1)], messages: [message(1)] });
    const ways = screen.getByRole("region", { name: "Ways to help" });
    await expect.element(ways).toBeVisible();
    const list = ways.element().querySelector("[data-count]") as HTMLElement;
    expect(list.dataset.count).toBe("1");
    expect(ways.element().querySelector("button")).toBeNull();
    const words = screen.getByRole("region", { name: "Words from donors" });
    expect(
      ways.element().compareDocumentPosition(words.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    // after the story, too
    const last = screen.getByText(BODY[2], { exact: true }).element();
    expect(
      last.compareDocumentPosition(ways.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  test("no items leaves Ways to help out", async () => {
    const screen = await mount();
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toBeVisible();
    expect(
      screen.getByRole("region", { name: "Ways to help" }).query()
    ).toBeNull();
  });
});

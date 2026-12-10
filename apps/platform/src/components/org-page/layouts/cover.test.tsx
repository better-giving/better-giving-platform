import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { BANNER, donates } from "#/__tests__/fixtures/layout-dom";
import {
  EIN,
  give,
  many,
  message,
  npo,
  org_layout,
  prose,
  story,
} from "#/__tests__/fixtures/org-layout";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import type { INpoPublic } from "$/pg/queries/npo";
import { Cover } from "./cover";
import type { IOrgLayout } from "./types";

vi.mock("#/hooks/use-user", () => ({
  use_user: () => ({ user: null, toggle_bookmark: vi.fn() }),
}));

afterEach(async () => {
  await cleanup();
  await reset_viewport();
});

const STORY =
  "We rescue surplus food from grocers and farms and give it away free at fourteen pantries, no sign-up and no questions.";

/** a banner, a short story and two campaigns, unless told otherwise */
function mount(o: Partial<IOrgLayout> = {}, n: Partial<INpoPublic> = {}) {
  const props = org_layout({
    give: many(give, 2),
    ...o,
    npo: npo({ image: BANNER, overview_pt: story(STORY), ...n }),
  });
  const Stub = createRoutesStub([
    { path: "/", Component: () => <Cover {...props} /> },
  ]);
  return render(<Stub initialEntries={["/"]} />);
}

const following = (a: Element, b: Element) =>
  !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("Cover", () => {
  test.each([
    [1440, 900, 300],
    [375, 812, 375 / 4],
  ])(
    "the banner runs edge to edge across the top at %i, no taller than %ipx",
    async (w, h, max) => {
      await page.viewport(w, h);
      const screen = await mount();
      const img = screen.container.querySelector("main img") as HTMLElement;
      await expect
        .poll(() => img.getBoundingClientRect().height)
        .toBeGreaterThan(0);
      const r = img.getBoundingClientRect();
      expect(r.left).toBeCloseTo(0, 0);
      expect(r.width).toBeCloseTo(w, 0);
      expect(r.height).toBeLessThanOrEqual(max + 0.5);
    }
  );

  test("with no banner there is no img and the page leads with the band", async () => {
    const screen = await mount({}, { image: null });
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toBeVisible();
    expect(screen.container.querySelector("main img")).toBeNull();
  });

  test("one column: the details row, Donate under it, the story, Ways to help, then the donors' words, with no side column", async () => {
    await page.viewport(1440, 900);
    const screen = await mount({ messages: [message(1)] });
    const h1 = screen.getByRole("heading", { level: 1 }).element();
    const row = screen
      .getByText(EIN, { exact: true })
      .element()
      .closest("ul") as HTMLElement;
    const [donate] = donates(
      screen.container.querySelector("main") as HTMLElement
    );
    const lead = screen.getByText(STORY).element();
    const ways = screen.getByRole("region", { name: "Ways to help" }).element();
    const words = screen
      .getByRole("region", { name: "Words from donors" })
      .element();
    const order = [h1, row, donate, lead, ways, words];
    for (let i = 1; i < order.length; i++) {
      expect(following(order[i - 1], order[i])).toBe(true);
    }
    // under the details row, not beside it, and on the column's left edge
    const d = donate.getBoundingClientRect();
    expect(d.top).toBeGreaterThanOrEqual(row.getBoundingClientRect().bottom);
    expect(d.left).toBeCloseTo(h1.getBoundingClientRect().left, 0);
    expect(lead.getBoundingClientRect().left).toBeCloseTo(d.left, 0);
  });

  test("two campaigns sit side by side as halves; three donor messages take a row", async () => {
    await page.viewport(1440, 900);
    const screen = await mount({
      messages: [message(1), message(2), message(3)],
    });
    const cards = screen
      .getByRole("article")
      .elements()
      .map((a) => a.getBoundingClientRect());
    expect(cards).toHaveLength(2);
    expect(cards[0].top).toBeCloseTo(cards[1].top, 0);
    const quotes = screen
      .getByRole("region", { name: "Words from donors" })
      .element()
      .querySelectorAll("li");
    const tops = Array.from(quotes).map((q) => q.getBoundingClientRect().top);
    expect(new Set(tops).size).toBe(1);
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

  test("no messages, no donors' words", async () => {
    const screen = await mount();
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toBeVisible();
    expect(
      screen.getByRole("region", { name: "Words from donors" }).query()
    ).toBeNull();
  });
});

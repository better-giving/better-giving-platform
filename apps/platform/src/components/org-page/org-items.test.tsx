import type { ReactNode } from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { BANNER } from "#/__tests__/fixtures/layout-dom";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { GiveCard } from "./give-card";
import type { IGiveItem, IProgramItem, IVideoItem } from "./items";
import { ItemsByCount } from "./items-by-count";

/** a square picture, so a slot that isn't 4:1 would show it uncropped */
const SQUARE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="teal"/></svg>'
)}`;

const NOW = Date.parse("2026-10-01T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

afterEach(async () => {
  await cleanup();
  await reset_viewport();
});

function mount(ui: ReactNode) {
  const Stub = createRoutesStub([{ path: "/", Component: () => ui }]);
  return render(<Stub initialEntries={["/"]} />);
}

const give = (n: number, o: Partial<IGiveItem> = {}): IGiveItem => ({
  kind: "campaign",
  id: `give-${n}`,
  title: `Clean water ${n}`,
  to: `/campaigns/${n}`,
  image: null,
  raised: 2400,
  goal: 7900,
  ends_at: null,
  byline: null,
  excerpt:
    "Wells for three villages in the Kasese district before the dry season.",
  ...o,
});

const gives = (n: number) => Array.from({ length: n }, (_, i) => give(i + 1));

const program = (n: number): IProgramItem => ({
  kind: "program",
  id: `program-${n}`,
  title: `School meals ${n}`,
  to: `/programs/${n}`,
  image: null,
  summary: "A hot lunch for every pupil, every school day.",
  goal: null,
  raised: 0,
});

const video = (n: number): IVideoItem => ({
  kind: "video",
  id: `video-${n}`,
  url: `https://www.youtube.com/watch?v=dQw4w9WgXc${n}`,
  title: null,
});

/** the column tracks a list lays out in, from its computed style */
function tracks(el: Element): number {
  return getComputedStyle(el).gridTemplateColumns.split(" ").length;
}

function list_of(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>("[data-count]");
  if (!el) throw new Error("no list rendered");
  return el;
}

describe("GiveCard", () => {
  test("says how long is left and how far it is from its goal", async () => {
    const screen = await mount(
      <div>
        <GiveCard
          now={NOW}
          item={give(1, {
            ends_at: new Date(NOW + 5 * DAY + HOUR).toISOString(),
          })}
        />
        <GiveCard
          now={NOW}
          item={give(2, { ends_at: new Date(NOW + 3 * HOUR).toISOString() })}
        />
        <GiveCard
          now={NOW}
          item={give(3, {
            ends_at: new Date(NOW - HOUR).toISOString(),
            goal: null,
            raised: 540,
            kind: "supporter",
            byline: "by Jane",
          })}
        />
        <GiveCard now={NOW} item={give(4)} />
        <GiveCard now={NOW} item={give(5, { raised: 9500, goal: 7900 })} />
        <GiveCard now={NOW} item={give(6, { raised: 0 })} />
      </div>
    );
    const card = (n: number) =>
      screen.getByRole("article").filter({ hasText: `Clean water ${n}` });

    await expect.element(card(1)).toMatchTextContent("Ends in 6 days");
    await expect.element(card(2)).toMatchTextContent("Ends today");
    await expect.element(card(3)).not.toMatchTextContent("Ends");
    await expect.element(card(4)).not.toMatchTextContent("Ends");

    // a goal draws the bar and "of"; none says what came in
    await expect
      .element(
        card(1).getByRole("progressbar", {
          name: "Clean water 1: amount raised",
        })
      )
      .toBeVisible();
    await expect.element(card(1)).toMatchTextContent("$2,400 of $7,900 goal");
    // nothing raised yet still states the goal
    await expect.element(card(6)).toMatchTextContent("$0 of $7,900 goal");
    const bar = card(1).getByRole("progressbar").element();
    expect(bar.getAttribute("aria-valuenow")).toBe("2400");
    expect(bar.getAttribute("aria-valuemax")).toBe("7900");
    // the line states the sum, never a percent
    await expect.element(card(1)).not.toMatchTextContent("%");
    // past its goal the bar reads full, not over
    const over = card(5).getByRole("progressbar").element();
    expect(over.getAttribute("aria-valuenow")).toBe("7900");
    await expect.element(card(5)).toMatchTextContent("$9,500 of $7,900 goal");
    expect(card(3).getByRole("progressbar").query()).toBeNull();
    await expect.element(card(3)).toMatchTextContent("$540 raised");
    // a supporter campaign is told apart by its byline alone, never a label
    await expect.element(card(3)).toMatchTextContent("by Jane");
    await expect.element(card(3)).not.toMatchTextContent("Supporter");
    await expect.element(card(3)).not.toMatchTextContent("Campaign");

    // the title is the card's only link
    expect(card(1).getByRole("link").elements()).toHaveLength(1);
  });
});

describe("card image", () => {
  test.each([
    [1440, 900],
    [375, 812],
  ])(
    "every card's image slot is 4:1 and the image fills it, at %i wide",
    async (width, height) => {
      await page.viewport(width, height);
      const pictured = <T extends { image: string | null }>(x: T) => ({
        ...x,
        image: SQUARE,
      });
      // two are halves, three are thirds; then three programs and the first
      // 3 of four campaigns. a phone stacks a lone card's image on top too
      const lists = [2, 3].map((n) => gives(n).map(pictured));
      const phone = width < 768;
      const screen = await mount(
        <div>
          {phone && <ItemsByCount items={gives(1).map(pictured)} now={NOW} />}
          {lists.map((items) => (
            <ItemsByCount key={items.length} items={items} now={NOW} />
          ))}
          <ItemsByCount
            items={[4, 5, 6].map((n) => pictured(program(n)))}
            now={NOW}
          />
          <ItemsByCount
            items={[10, 11, 12, 13].map((n) => pictured(give(n)))}
            now={NOW}
          />
        </div>
      );
      await expect
        .element(screen.getByRole("link", { name: "School meals 4" }))
        .toBeVisible();

      const cards = Array.from(
        screen.container.querySelectorAll<HTMLElement>("article")
      ).filter((a) => a.checkVisibility());
      expect(cards).toHaveLength(phone ? 12 : 11);
      for (const card of cards) {
        const slot = (
          card.firstElementChild as HTMLElement
        ).getBoundingClientRect();
        const box = card.getBoundingClientRect();
        expect(Math.abs(slot.width / slot.height - 4) / 4).toBeLessThan(0.01);
        // across the top of the card, edge to edge inside its 1px border, at
        // every count: the halves, the thirds and the programs alike
        expect(slot.top).toBeCloseTo(box.top + card.clientTop, 0);
        expect(slot.width).toBeCloseTo(card.clientWidth, 0);
        const img = card.querySelector("img") as HTMLImageElement;
        await expect.poll(() => img.complete).toBe(true);
        const shown = img.getBoundingClientRect();
        expect(shown.width).toBeCloseTo(slot.width, 0);
        expect(shown.height).toBeCloseTo(slot.height, 0);
        // a square picture in a 4:1 slot fills it by cropping, not squeezing
        expect(getComputedStyle(img).objectFit).toBe("cover");
      }
    }
  );

  test("a lone card at 1440 sets its image beside the text, filling the card's height, a campaign and a program alike", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(
      <div>
        <ItemsByCount items={[{ ...give(1), image: SQUARE }]} now={NOW} />
        <ItemsByCount items={[{ ...program(1), image: SQUARE }]} now={NOW} />
      </div>
    );
    await expect
      .element(screen.getByRole("link", { name: "School meals 1" }))
      .toBeVisible();
    for (const card of screen.container.querySelectorAll("article")) {
      const slot = (
        card.firstElementChild as HTMLElement
      ).getBoundingClientRect();
      const title = card.querySelector("h3") as HTMLElement;
      const text = (title.parentElement as HTMLElement).getBoundingClientRect();
      expect(slot.left).toBeCloseTo(card.getBoundingClientRect().left + 1, 0);
      expect(slot.right).toBeLessThanOrEqual(text.left + 0.5);
      expect(slot.height).toBeCloseTo(card.clientHeight, 0);
      expect(slot.width).toBeLessThan(card.clientWidth / 2);
      const img = card.querySelector("img") as HTMLImageElement;
      await expect.poll(() => img.complete).toBe(true);
      expect(getComputedStyle(img).objectFit).toBe("cover");
      expect(img.getBoundingClientRect().height).toBeCloseTo(slot.height, 0);
    }
  });

  test("neighbouring cards end on one line, with or without an end date, and the bar spans the text column", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(
      <ItemsByCount
        items={[
          give(1, { ends_at: new Date(NOW + 5 * DAY).toISOString() }),
          give(2),
        ]}
        now={NOW}
      />
    );
    const bars = screen.getByRole("progressbar").elements();
    expect(bars).toHaveLength(2);
    const [a, b] = bars.map((x) => x.getBoundingClientRect());
    expect(a.top).toBeCloseTo(b.top, 0);
    // track → GoalBar root → the figures block → the text column
    const column = bars[0].parentElement?.parentElement
      ?.parentElement as HTMLElement;
    const inner = column.getBoundingClientRect().width - 32; // p-4 either side
    expect(a.width).toBeCloseTo(inner, 0);
  });

  test("a card with no goal has no bar and no band where one would be, beside cards that have one", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(
      <ItemsByCount
        items={[
          give(1, { ends_at: new Date(NOW + 5 * DAY).toISOString() }),
          give(2),
          give(3, { goal: null }),
        ]}
        now={NOW}
      />
    );
    const card = screen
      .getByRole("article")
      .filter({ hasText: "Clean water 3" });
    await expect.element(card).toMatchTextContent("$2,400 raised");
    expect(card.getByRole("progressbar").query()).toBeNull();
    // the raised line follows the title at the column's gap
    const title = card.getByRole("heading").element();
    const raised = card.getByText("$2,400 raised").element();
    const gap = Number.parseFloat(
      getComputedStyle(title.parentElement as HTMLElement).rowGap
    );
    expect(
      raised.getBoundingClientRect().top - title.getBoundingClientRect().bottom
    ).toBeCloseTo(gap, 0);
    // the cards in the row still share a bottom edge
    const boxes = screen
      .getByRole("article")
      .elements()
      .map((a) => a.getBoundingClientRect().bottom);
    expect(new Set(boxes).size).toBe(1);
  });

  test("a program card on a phone has its image across the top and the title on at most two lines", async () => {
    await page.viewport(375, 812);
    const screen = await mount(
      <ItemsByCount
        items={[
          {
            ...program(1),
            image: BANNER,
            title: "After-school reading clubs for every primary pupil",
          },
        ]}
        now={NOW}
      />
    );
    const link = screen.getByRole("link", { name: /After-school reading/ });
    await expect.element(link).toBeVisible();
    const card = link.element().closest("article") as HTMLElement;
    const slot = (
      card.firstElementChild as HTMLElement
    ).getBoundingClientRect();
    const title = card.querySelector("h3") as HTMLElement;
    const text = (title.parentElement as HTMLElement).getBoundingClientRect();
    expect(slot.width).toBeCloseTo(card.clientWidth, 0);
    expect(Math.abs(slot.width / slot.height - 4) / 4).toBeLessThan(0.01);
    expect(text.top).toBeGreaterThanOrEqual(slot.bottom - 0.5);
    const lines =
      title.getBoundingClientRect().height /
      Number.parseFloat(getComputedStyle(title).lineHeight);
    expect(Math.round(lines)).toBeLessThanOrEqual(2);
  });

  test("the feature card's excerpt shows on a phone too", async () => {
    await page.viewport(375, 812);
    const screen = await mount(<ItemsByCount items={gives(1)} now={NOW} />);
    await expect
      .element(screen.getByText("Wells for three villages"))
      .toBeVisible();
  });
});

describe("ItemsByCount", () => {
  test("1, 2 and 3 items take a feature card, halves and thirds; none renders nothing", async () => {
    await page.viewport(1440, 900);

    const none = await mount(<ItemsByCount items={[]} now={NOW} />);
    expect(none.container.querySelector("[data-count]")).toBeNull();
    expect(none.container.querySelector("article")).toBeNull();
    await cleanup();

    const one = await mount(<ItemsByCount items={gives(1)} now={NOW} />);
    const feature = list_of(one.container);
    expect(feature.dataset.count).toBe("1");
    expect(tracks(feature)).toBe(1);
    await expect
      .element(one.getByText("Wells for three villages"))
      .toBeVisible();
    await cleanup();

    const two = await mount(<ItemsByCount items={gives(2)} now={NOW} />);
    expect(tracks(list_of(two.container))).toBe(2);
    // the excerpt is the feature card's alone
    expect(two.getByText("Wells for three villages").query()).toBeNull();
    await cleanup();

    const three = await mount(<ItemsByCount items={gives(3)} now={NOW} />);
    expect(tracks(list_of(three.container))).toBe(3);
  });

  test("a phone stacks every count", async () => {
    await page.viewport(375, 812);
    const screen = await mount(<ItemsByCount items={gives(3)} now={NOW} />);
    expect(tracks(list_of(screen.container))).toBe(1);
  });

  test("programs take the count grid: one across the row, halves, thirds, then the first 3", async () => {
    await page.viewport(1440, 900);
    const one = await mount(<ItemsByCount items={[program(1)]} now={NOW} />);
    const list = list_of(one.container);
    expect(tracks(list)).toBe(1);
    const card = list.querySelector("article") as HTMLElement;
    expect(card.getBoundingClientRect().width).toBeCloseTo(
      list.getBoundingClientRect().width,
      0
    );
    await expect
      .element(one.getByRole("link", { name: "School meals 1" }))
      .toBeVisible();
    await cleanup();

    const two = await mount(
      <ItemsByCount items={[program(1), program(2)]} now={NOW} />
    );
    expect(tracks(list_of(two.container))).toBe(2);
    const halves = two
      .getByRole("article")
      .elements()
      .map((a) => a.getBoundingClientRect());
    expect(halves[0].top).toBeCloseTo(halves[1].top, 0);
    expect(halves[1].left).toBeGreaterThan(halves[0].right - 1);
    await cleanup();

    const four = await mount(
      <ItemsByCount items={[1, 2, 3, 4].map((n) => program(n))} now={NOW} />
    );
    expect(tracks(list_of(four.container))).toBe(3);
    // past three, programs take the campaigns' rule: the first 3, then the rest
    expect(
      four.getByRole("link", { name: "School meals 4" }).query()
    ).toBeNull();
    await four.getByRole("button", { name: "See all 4" }).click();
    await expect
      .element(four.getByRole("link", { name: "School meals 4" }))
      .toHaveFocus();
  });

  test("programs in halves anchor their progress to the card's bottom, whatever the summary", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(
      <ItemsByCount
        items={[
          { ...program(1), goal: 5000, raised: 1200, summary: "" },
          {
            ...program(2),
            goal: 900,
            raised: 300,
            summary:
              "Breakfast and a hot lunch for every pupil in four district schools, every school day of the year, cooked by parents on site from local produce bought at the weekly market.",
          },
        ]}
        now={NOW}
      />
    );
    const bars = screen.getByRole("progressbar").elements();
    expect(bars).toHaveLength(2);
    const [a, b] = bars.map((x) => x.getBoundingClientRect());
    expect(a.top).toBeCloseTo(b.top, 0);
    // the figures' line sits on the column's bottom padding, inside the
    // card's 1px edge; the articles' own bottoms match whatever happens, the
    // grid stretches them
    const edge = 16 + 1; // p-4 below the column, then the border
    const articles = screen.getByRole("article").elements();
    expect(articles).toHaveLength(2);
    for (const [i, figures] of ["$1,200 of $5,000", "$300 of $900"].entries()) {
      const line = screen.getByText(figures).element();
      expect(articles[i].getBoundingClientRect().bottom).toBeCloseTo(
        line.getBoundingClientRect().bottom + edge,
        0
      );
    }
  });

  test("a lone program is a feature card: its title is larger than a program's in a pair", async () => {
    await page.viewport(1440, 900);
    const size = (container: HTMLElement) =>
      Number.parseFloat(
        getComputedStyle(container.querySelector("h3") as HTMLElement).fontSize
      );
    const one = await mount(<ItemsByCount items={[program(1)]} now={NOW} />);
    const lone = size(one.container);
    await cleanup();
    const two = await mount(
      <ItemsByCount items={[program(1), program(2)]} now={NOW} />
    );
    expect(lone).toBeGreaterThan(size(two.container));
  });

  test("a reveal rises in only what it brought, the first at no delay", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(<ItemsByCount items={gives(5)} now={NOW} />);
    await screen.getByRole("button", { name: "See all 5" }).click();
    await expect
      .element(screen.getByRole("link", { name: "Clean water 5", exact: true }))
      .toBeVisible();

    const items = [...list_of(screen.container).children] as HTMLElement[];
    const rises = items.map((li) => /\bstarting:/.test(li.className));
    expect(rises).toEqual([false, false, false, true, true]);
    // what was there before the press carries no delay either
    expect(items.slice(0, 3).map((li) => li.style.transitionDelay)).toEqual(
      Array(3).fill("")
    );
    expect(items[3].style.transitionDelay).toContain("* 0 /");
    expect(items[4].style.transitionDelay).toContain("* 1 /");
  });

  test('a phone shows the same first 3, and "See all N" the rest', async () => {
    await page.viewport(375, 812);
    const screen = await mount(<ItemsByCount items={gives(8)} now={NOW} />);
    const link = (n: number) =>
      screen.getByRole("link", { name: `Clean water ${n}`, exact: true });

    await expect.element(link(3)).toBeVisible();
    expect(link(4).query()).toBeNull();
    await screen.getByRole("button", { name: "See all 8" }).click();
    await expect.element(link(8)).toBeVisible();
    await expect.element(link(4)).toHaveFocus();
  });

  test("videos: one full, two halves, three as one large over two", async () => {
    await page.viewport(1440, 900);

    const one = await mount(<ItemsByCount items={[video(1)]} now={NOW} />);
    expect(tracks(list_of(one.container))).toBe(1);
    await cleanup();

    const two = await mount(
      <ItemsByCount items={[video(1), video(2)]} now={NOW} />
    );
    expect(tracks(list_of(two.container))).toBe(2);
    await cleanup();

    const three = await mount(
      <ItemsByCount items={[video(1), video(2), video(3)]} now={NOW} />
    );
    const set = list_of(three.container);
    expect(set.dataset.count).toBe("3");
    expect(tracks(set)).toBe(1);
    const small = set.lastElementChild as HTMLElement;
    expect(tracks(small)).toBe(2);
    // untitled frames are still told apart
    expect(
      three.container.querySelector('iframe[title="Video 3 of 3"]')
    ).not.toBeNull();
  });

  test('4+ shows the first 3 and "See all N" brings in the rest', async () => {
    await page.viewport(1440, 900);
    const screen = await mount(<ItemsByCount items={gives(5)} now={NOW} />);
    const link = (n: number) =>
      screen.getByRole("link", { name: `Clean water ${n}`, exact: true });

    await expect.element(link(3)).toBeVisible();
    expect(link(4).query()).toBeNull();
    await screen.getByRole("button", { name: "See all 5" }).click();

    await expect.element(link(5)).toBeVisible();
    await expect.element(link(4)).toHaveFocus();
    expect(
      screen.getByRole("button", { name: "See all 5" }).query()
    ).toBeNull();
  });
});

describe("stack", () => {
  test("a stacked list keeps three campaigns in one column at 1440, for a narrow reading column", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(
      <ItemsByCount items={gives(3)} now={NOW} stack />
    );
    const cards = Array.from(
      screen.container.querySelectorAll("ul[data-count='3'] > li")
    );
    expect(cards).toHaveLength(3);
    const lefts = new Set(
      cards.map((c) => Math.round(c.getBoundingClientRect().left))
    );
    expect(lefts.size).toBe(1);
  });

  test("a stacked list of five keeps its first 3 in one column at 1440, before and after 'See all'", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(
      <ItemsByCount items={gives(5)} now={NOW} stack />
    );
    const lefts = () =>
      new Set(
        Array.from(screen.container.querySelectorAll("ul[data-count='5'] > li"))
          .filter((li) => li.checkVisibility())
          .map((li) => Math.round(li.getBoundingClientRect().left))
      );
    expect(lefts().size).toBe(1);
    await screen.getByRole("button", { name: "See all 5 campaigns" }).click();
    expect(lefts().size).toBe(1);
  });

  test("untitled videos name the whole set, even before 'See all' shows the rest", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(
      <ItemsByCount
        items={[video(1), video(2), video(3), video(4)]}
        now={NOW}
      />
    );
    const titles = Array.from(screen.container.querySelectorAll("iframe")).map(
      (f) => f.title
    );
    expect(titles).toEqual(["Video 1 of 4", "Video 2 of 4", "Video 3 of 4"]);
  });
});

describe("See all", () => {
  test("four videos show the first 3 and 'See all 4 videos', which brings in the fourth", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(
      <ItemsByCount
        items={[video(1), video(2), video(3), video(4)]}
        now={NOW}
      />
    );
    const frames = () => screen.container.querySelectorAll("iframe").length;
    expect(frames()).toBe(3);

    await screen.getByRole("button", { name: "See all 4 videos" }).click();

    expect(frames()).toBe(4);
    expect(
      screen.getByRole("button", { name: "See all 4 videos" }).query()
    ).toBeNull();
  });

  test("campaigns and programs past 3 each get a button that says which", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(
      <ItemsByCount
        items={[...gives(5), program(1), program(2), program(3), program(4)]}
        now={NOW}
      />
    );
    await expect
      .element(screen.getByRole("button", { name: "See all 5 campaigns" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "See all 4 programs" }))
      .toBeVisible();
  });
});

describe("no kind label", () => {
  test("a mixed list names no card's kind: a supporter campaign shows its byline alone", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(
      <ItemsByCount
        items={[
          give(1, { kind: "supporter", byline: "by Maya Lin" }),
          give(2),
          program(1),
          video(1),
        ]}
        now={NOW}
      />
    );
    await expect.element(screen.getByText("by Maya Lin")).toBeVisible();
    const lines = Array.from(
      screen.container.querySelectorAll("article p")
    ).filter((p) =>
      /^(Campaign|Supporter campaign|Program)$/.test(p.textContent ?? "")
    );
    expect(lines).toEqual([]);
  });
});

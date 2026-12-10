import type { ComponentType } from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import {
  BANNER,
  donates,
  header_donate,
  pinned_to_bottom,
  scroll_past_hero_donate,
} from "#/__tests__/fixtures/layout-dom";
import {
  above_fold,
  EIN,
  give,
  header_donate_in_view,
  in_view,
  LONG_NAME,
  many,
  npo,
  org_figures,
  org_layout,
  program,
  prose,
  story,
  supporter_fund,
  TAGLINE_MAX,
  video,
} from "#/__tests__/fixtures/org-layout";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import type { INpoPublic } from "$/pg/queries/npo";
import { Article } from "./article";
import { Cover } from "./cover";
import { Hub } from "./hub";
import { Intro } from "./intro";
import type { IOrgLayout } from "./types";

// the viewer the header's favorite button reads; null is signed out
vi.mock("#/hooks/use-user", () => ({
  use_user: () => ({ user: null, toggle_bookmark: vi.fn() }),
}));

afterEach(async () => {
  await cleanup();
  await reset_viewport();
  window.scrollTo(0, 0);
});

/** each layout with the content the size rules give it */
const LAYOUTS: [
  string,
  ComponentType<IOrgLayout>,
  Partial<IOrgLayout>,
  Partial<INpoPublic>,
][] = [
  ["Intro", Intro, {}, { overview_pt: story("") }],
  ["Cover", Cover, { give: many(give, 2) }, {}],
  [
    "Article",
    Article,
    { give: [give(1)] },
    { overview_pt: story(prose(900), prose(400)) },
  ],
  [
    "Hub",
    Hub,
    {
      give: [supporter_fund(1), ...many(give, 8)],
      programs: many(program, 3),
      videos: many(video, 2),
    },
    { overview_pt: story(prose(600)) },
  ],
];

const SIZES = [
  [1440, 900],
  [375, 812],
] as const;

function mount(
  Layout: ComponentType<IOrgLayout>,
  o: Partial<IOrgLayout> = {},
  n: Partial<INpoPublic> = {}
) {
  const props = org_layout({ ...o, npo: npo({ image: BANNER, ...n }) });
  const Stub = createRoutesStub([
    { path: "/", Component: () => <Layout {...props} /> },
  ]);
  return render(<Stub initialEntries={["/"]} />);
}

/** the page has settled: fonts loaded, and two frames drawn so observers have reported */
async function settled() {
  await document.fonts.ready;
  for (let i = 0; i < 2; i++) {
    await new Promise((r) => requestAnimationFrame(() => r(null)));
  }
}

const main_of = (c: HTMLElement) => c.querySelector("main") as HTMLElement;

describe.each(LAYOUTS)("%s", (_, Layout, content, org) => {
  test.each(SIZES)(
    "the tallest hero (a long name, the tagline at its limit) keeps Donate and the registration in the first screen at %i",
    async (w, h) => {
      await page.viewport(w, h);
      const screen = await mount(Layout, content, {
        ...org,
        name: LONG_NAME,
        tagline: TAGLINE_MAX,
      });
      const main = main_of(screen.container);
      await expect.poll(() => donates(main).some(above_fold)).toBe(true);
      const credential = screen.getByText(EIN, { exact: true });
      await expect.poll(() => in_view(credential.element())).toBe(true);
      // a font swap or a late image can reflow the hero after its first good
      // frame: it must still hold once the page has settled
      await settled();
      expect(donates(main).some(above_fold)).toBe(true);
      expect(in_view(credential.element())).toBe(true);
    }
  );

  test.each(SIZES)(
    "the logo is in the header alone: no mark in the page, the name wraps in full as the one h1, at %i",
    async (w, h) => {
      await page.viewport(w, h);
      const screen = await mount(Layout, content, {
        ...org,
        logo: null,
        name: LONG_NAME,
      });
      const main = main_of(screen.container);
      const h1 = screen.getByRole("heading", { level: 1 });
      await expect.element(h1).toBeVisible();
      await expect
        .element(
          screen.getByRole("banner").getByRole("link", { name: /, home$/ })
        )
        .toBeVisible();
      // the header's monogram is the only mark on the page
      expect(screen.container.querySelectorAll("[data-monogram]")).toHaveLength(
        2 // the header's and the footer's
      );
      expect(main.querySelector("[data-monogram]")).toBeNull();
      expect(screen.getByRole("heading", { level: 1 }).elements()).toHaveLength(
        1
      );
      // wrapped in full, never cut off
      const box = h1.element();
      expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1);
      expect(getComputedStyle(box).textOverflow).not.toBe("ellipsis");
    }
  );

  test("no middle dot anywhere, and the registration ends the details row", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(Layout, content, org);
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("·");
    const row = screen.getByText(EIN, { exact: true }).element().closest("ul");
    expect(row?.lastElementChild).toHaveTextContent(`EIN ${EIN}`);
  });

  test.each([3322, 0])(
    "shows none of the org's own figures, with %i raised and a goal stored",
    async (raised) => {
      const figures = { contributions_total: raised, target: "8000" };
      const screen = await mount(Layout, {}, { ...org, ...figures });
      await expect
        .element(screen.getByRole("heading", { level: 1 }))
        .toBeVisible();
      expect(
        org_figures(screen.container, npo({ ...org, ...figures }))
      ).toEqual([]);
    }
  );

  test("on a phone the header's Donate waits until the hero's has scrolled away", async () => {
    await page.viewport(375, 812);
    const screen = await mount(Layout, content, org);
    const root = screen.container;
    await expect
      .poll(() =>
        donates(main_of(root)).some((d) => d.checkVisibility() && in_view(d))
      )
      .toBe(true);
    // the header's observer has reported by now: its Donate is still out
    await settled();
    expect(header_donate(root)).toBeUndefined();
    // room to scroll past the hero is the test's to provide, not the face's
    const room = document.createElement("div");
    room.style.height = "2000px";
    document.body.append(room);
    try {
      scroll_past_hero_donate(root);
      await expect.poll(() => header_donate(root)).toBeDefined();
      await expect.poll(() => header_donate_in_view(root)).toBe(true);
    } finally {
      room.remove();
    }
  });

  test.each(SIZES)(
    "nothing is pinned to the screen's bottom edge at %i",
    async (w, h) => {
      await page.viewport(w, h);
      const screen = await mount(Layout, content, org);
      await expect
        .element(screen.getByRole("heading", { level: 1 }))
        .toBeVisible();
      expect(pinned_to_bottom(screen.container)).toEqual([]);
    }
  );

  test("no kind label and no supporter heading: one Campaigns list", async () => {
    await page.viewport(1440, 900);
    const screen = await mount(Layout, content, org);
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toBeVisible();
    // no supporter wording anywhere: a heading, a label or a pill
    expect(screen.container.textContent).not.toMatch(/supporter|fundraiser/i);
    // the cards are there to be checked, and none names its kind
    const cards = screen.container.querySelectorAll("article");
    if (content.give?.length) expect(cards.length).toBeGreaterThan(0);
    for (const el of screen.container.querySelectorAll("article *")) {
      if (el.children.length > 0) continue;
      expect(el.textContent?.trim()).not.toMatch(/^(Campaign|Program|Video)$/);
    }
    // one Campaigns list: at most one heading names campaigns
    const headings = screen
      .getByRole("heading", { level: 2 })
      .elements()
      .map((h) => h.textContent ?? "");
    expect(headings.filter((h) => /campaign/i.test(h)).length).toBeLessThan(2);
  });
});

/** the left edge of the first thing drawn in `root`'s first page shape */
function content_left(root: Element): number {
  const shape = root.querySelector(".page") as HTMLElement;
  const first = shape.firstElementChild as HTMLElement;
  return first.getBoundingClientRect().left;
}

describe("one page edge", () => {
  // Intro's card is centered on the band from md, so only on a phone does it
  // start on the header's edge; the desktop case is its own test below
  for (const [name, Layout, content, org] of LAYOUTS) {
    test.each(name === "Intro" ? ([[375, 812]] as const) : SIZES)(
      `${name}: the header, the hero and the footer start on one edge at %i`,
      async (w, h) => {
        await page.viewport(w, h);
        const screen = await mount(Layout, content, org);
        await expect
          .element(screen.getByRole("heading", { level: 1 }))
          .toBeVisible();
        const c = screen.container;
        const header = content_left(c.querySelector("header") as Element);
        const main = content_left(main_of(c));
        const footer = content_left(c.querySelector("footer") as Element);
        expect(Math.abs(main - header)).toBeLessThanOrEqual(1);
        expect(Math.abs(footer - header)).toBeLessThanOrEqual(1);
      }
    );
  }

  test.each(SIZES)(
    "Article: the banner spans the page between the header's gutters at %i",
    async (w, h) => {
      await page.viewport(w, h);
      const [, Layout, content, org] = LAYOUTS.find(
        ([n]) => n === "Article"
      ) as (typeof LAYOUTS)[number];
      const screen = await mount(Layout, content, org);
      const banner = screen.container.querySelector(
        "main figure img"
      ) as HTMLElement;
      await expect
        .poll(() => banner.getBoundingClientRect().width)
        .toBeGreaterThan(0);
      const shape = screen.container.querySelector("header .page") as Element;
      const r = shape.getBoundingClientRect();
      const s = getComputedStyle(shape);
      const img = banner.getBoundingClientRect();
      expect(
        Math.abs(img.left - (r.left + Number.parseFloat(s.paddingLeft)))
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(img.right - (r.right - Number.parseFloat(s.paddingRight)))
      ).toBeLessThanOrEqual(1);
    }
  );

  test("Intro: from md the card is centered between the header's gutters", async () => {
    await page.viewport(1440, 900);
    const [, Layout, content, org] = LAYOUTS.find(
      ([n]) => n === "Intro"
    ) as (typeof LAYOUTS)[number];
    const screen = await mount(Layout, content, org);
    const card = screen.getByRole("region", { name: /^Give to/ });
    await expect.element(card).toBeVisible();
    const shape = screen.container.querySelector("header .page") as Element;
    const r = shape.getBoundingClientRect();
    const s = getComputedStyle(shape);
    const box = card.element().getBoundingClientRect();
    const left = box.left - (r.left + Number.parseFloat(s.paddingLeft));
    const right = r.right - Number.parseFloat(s.paddingRight) - box.right;
    expect(left).toBeGreaterThan(100);
    expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
  });
});

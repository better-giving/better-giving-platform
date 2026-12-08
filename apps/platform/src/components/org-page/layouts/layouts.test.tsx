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
    expect(screen.container.textContent).not.toMatch(/supporter campaign/i);
    for (const p of screen.container.querySelectorAll("article p")) {
      expect(p.textContent).not.toMatch(/^(Campaign|Program)$/);
    }
  });
});

/** the left edge of the first thing drawn in `root`'s first page shape */
function content_left(root: Element): number {
  const shape = root.querySelector(".page") as HTMLElement;
  const first = shape.firstElementChild as HTMLElement;
  return first.getBoundingClientRect().left;
}

describe("one page edge", () => {
  for (const [name, Layout, content, org] of LAYOUTS.filter(([n]) =>
    ["Cover", "Hub"].includes(n)
  )) {
    test.each(SIZES)(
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
});

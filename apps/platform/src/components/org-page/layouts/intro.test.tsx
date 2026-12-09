import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { donates } from "#/__tests__/fixtures/layout-dom";
import {
  message,
  npo,
  org_layout,
  story,
} from "#/__tests__/fixtures/org-layout";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import type { INpoPublic } from "$/pg/queries/npo";
import { Intro } from "./intro";
import type { IOrgLayout } from "./types";

vi.mock("#/hooks/use-user", () => ({
  use_user: () => ({ user: null, toggle_bookmark: vi.fn() }),
}));

afterEach(async () => {
  await cleanup();
  await reset_viewport();
});

/** no story and nothing listed, unless told otherwise */
function mount(o: Partial<IOrgLayout> = {}, n: Partial<INpoPublic> = {}) {
  const props = org_layout({
    ...o,
    npo: npo({ overview_pt: story(""), ...n }),
  });
  const Stub = createRoutesStub([
    { path: "/", Component: () => <Intro {...props} /> },
  ]);
  return render(<Stub initialEntries={["/"]} />);
}

const card_of = (c: HTMLElement) =>
  c.querySelector('main section[aria-label^="Give to"]') as HTMLElement;

describe("Intro", () => {
  test("at 1440 the card is centred on the page, no wider than 36rem, and Donate spans it", async () => {
    await page.viewport(1440, 900);
    const screen = await mount();
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toBeVisible();
    const card = card_of(screen.container).getBoundingClientRect();
    expect(card.width).toBeLessThanOrEqual(576);
    expect(Math.abs(card.left - (1440 - card.right))).toBeLessThanOrEqual(1);
    const [donate] = donates(card_of(screen.container));
    const d = donate.getBoundingClientRect();
    const inset = Number.parseFloat(
      getComputedStyle(card_of(screen.container)).paddingLeft
    );
    expect(d.width).toBeCloseTo(card.width - 2 * inset - 2, 0);
  });

  test("at 375 the card fills the page between its gutters", async () => {
    await page.viewport(375, 812);
    const screen = await mount();
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toBeVisible();
    const card = card_of(screen.container).getBoundingClientRect();
    expect(card.left).toBeCloseTo(20, 0);
    expect(card.right).toBeCloseTo(355, 0);
  });

  test("the card holds no logo, the header's monogram does; the tagline shows only when there is one", async () => {
    const screen = await mount({}, { name: "Riverside Literacy", logo: null });
    const header_mark = screen
      .getByRole("banner")
      .element()
      .querySelector("[data-monogram]");
    await expect.poll(() => header_mark?.textContent).toBe("R");
    expect(
      card_of(screen.container).querySelector("[data-monogram], img")
    ).toBeNull();
    await expect
      .element(screen.getByText("Every adult a reader."))
      .toBeVisible();
    await cleanup();

    const bare = await mount({}, { tagline: null });
    await expect.element(bare.getByRole("heading", { level: 1 })).toBeVisible();
    expect(bare.getByText("Every adult a reader.").query()).toBeNull();
  });

  test("a list that failed to load keeps its line under the card, and donors' words follow", async () => {
    const screen = await mount({
      failed: { give: true, programs: false, videos: false },
      messages: [message(1)],
    });
    const line = screen.getByText(
      "We couldn't load this nonprofit's campaigns right now. Please try again later."
    );
    await expect.element(line).toBeVisible();
    const words = screen.getByRole("region", { name: "Words from donors" });
    await expect.element(words).toBeVisible();
    const card = card_of(screen.container);
    expect(
      card.compareDocumentPosition(line.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      line.element().compareDocumentPosition(words.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  test("nothing failed and no messages: the card alone", async () => {
    const screen = await mount();
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toBeVisible();
    expect(screen.getByRole("heading", { level: 2 }).query()).toBeNull();
  });
});

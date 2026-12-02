import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, test } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { TopBar } from "./top-bar";

type Bar = ComponentProps<typeof TopBar>;

const mount = (bar: Bar) =>
  render(
    <MemoryRouter>
      <TopBar {...bar} />
    </MemoryRouter>
  );

// vitest's browser default: a width set here would otherwise reach the next file
afterEach(async () => {
  await cleanup();
  await page.viewport(414, 896);
});

const header = () => document.querySelector("header");
const phone = () => page.viewport(375, 800);
const desktop = () => page.viewport(1440, 900);

const trail = [
  { label: "Programs", to: "/programs" },
  { label: "Clean water", to: "/programs/3" },
  { label: "Edit milestone" },
];

describe("TopBar standalone", () => {
  test("a bar of secondary alone is drawn from 768px and gone under it", async () => {
    await desktop();
    const wide = await mount({
      secondary: <button type="button">Bell</button>,
    });
    await expect
      .element(wide.getByRole("button", { name: "Bell" }))
      .toBeVisible();
    expect(getComputedStyle(header() as HTMLElement).display).not.toBe("none");
    await cleanup();

    await phone();
    await mount({ secondary: <button type="button">Bell</button> });
    expect(getComputedStyle(header() as HTMLElement).display).toBe("none");
  });

  test("a bar with nothing to draw renders no header", async () => {
    await mount({ phone_title: undefined, secondary: null, actions: false });
    expect(header()).toBeNull();
  });

  test("a phone title alone is drawn under 768px and gone from it", async () => {
    await phone();
    const narrow = await mount({ phone_title: "Banking" });
    await expect.element(narrow.getByText("Banking")).toBeVisible();
    await cleanup();

    await desktop();
    await mount({ phone_title: "Banking" });
    expect(getComputedStyle(header() as HTMLElement).display).toBe("none");
  });

  test("actions keep the bar at both widths while secondary leaves under 768px", async () => {
    const bar = {
      actions: <button type="button">Save</button>,
      secondary: <button type="button">Bell</button>,
    };
    await phone();
    const narrow = await mount(bar);
    await expect
      .element(narrow.getByRole("button", { name: "Save" }))
      .toBeVisible();
    // a display:none element is out of the role tree, so it is absent, not just unseen
    expect(narrow.getByRole("button", { name: "Bell" }).query()).toBeNull();
    await cleanup();

    await desktop();
    const wide = await mount(bar);
    await expect
      .element(wide.getByRole("button", { name: "Bell" }))
      .toBeVisible();
  });
});

describe("TopBar crumbs fold under 768px", () => {
  test("the trail shows from 768px with no back button", async () => {
    await desktop();
    const screen = await mount({ crumbs: trail });
    await expect
      .element(screen.getByRole("navigation", { name: "Breadcrumb" }))
      .toBeVisible();
    // a display:none element is out of the role tree, so it is absent, not just unseen
    expect(
      screen.getByRole("link", { name: "Back to Clean water" }).query()
    ).toBeNull();
  });

  test("a phone gets a back button to the page above and the current page's name", async () => {
    await phone();
    const screen = await mount({ crumbs: trail });
    const back = screen.getByRole("link", { name: "Back to Clean water" });
    await expect.element(back).toBeVisible();
    expect(back.element().getAttribute("href")).toBe("/programs/3");
    await expect
      .element(screen.getByRole("paragraph"))
      .toHaveTextContent("Edit milestone");
    // a display:none element is out of the role tree, so it is absent, not just unseen
    expect(
      screen.getByRole("navigation", { name: "Breadcrumb" }).query()
    ).toBeNull();
  });

  test("a parent given as an href gets a back button to it", async () => {
    await phone();
    const screen = await mount({
      crumbs: [{ label: "Docs", href: "/docs" }, { label: "Guide" }],
    });
    const back = screen.getByRole("link", { name: "Back to Docs" });
    await expect.element(back).toBeVisible();
    expect(back.element().getAttribute("href")).toBe("/docs");
  });

  test("a lone crumb has no back button, only its name", async () => {
    await phone();
    const screen = await mount({ crumbs: [{ label: "Banking" }] });
    await expect
      .element(screen.getByRole("paragraph"))
      .toHaveTextContent("Banking");
    expect(screen.getByRole("link").elements()).toHaveLength(0);
  });

  test("a parent with neither to nor href gets no back button", async () => {
    await phone();
    const screen = await mount({
      crumbs: [{ label: "Archive" }, { label: "Report" }],
    });
    await expect
      .element(screen.getByRole("paragraph"))
      .toHaveTextContent("Report");
    expect(screen.getByRole("link").elements()).toHaveLength(0);
  });

  test("phone_title replaces the current page's name on a phone only", async () => {
    await phone();
    const narrow = await mount({ crumbs: trail, phone_title: "Milestone" });
    await expect
      .element(narrow.getByRole("paragraph"))
      .toHaveTextContent("Milestone", { normalizeWhitespace: true });
    expect(narrow.getByRole("paragraph").element().textContent).toBe(
      "Milestone"
    );
    await cleanup();

    await desktop();
    const wide = await mount({ crumbs: trail, phone_title: "Milestone" });
    await expect
      .element(wide.getByText("Milestone", { exact: true }))
      .not.toBeVisible();
    await expect
      .element(wide.getByText("Edit milestone", { exact: true }).first())
      .toBeVisible();
  });

  test("labels override the nav's and the back button's names", async () => {
    await phone();
    const screen = await mount({
      crumbs: trail,
      labels: { breadcrumb: "Fil d'Ariane", back: (l) => `Retour a ${l}` },
    });
    await expect
      .element(screen.getByRole("link", { name: "Retour a Clean water" }))
      .toBeVisible();
    // the trail is display:none on a phone, so read the nav off the DOM
    expect(
      screen.container.querySelector('nav[aria-label="Fil d\'Ariane"]')
    ).not.toBeNull();
  });
});

describe("TopBar title", () => {
  test("title shows at every width alone, and under 768px yields to phone_title", async () => {
    await phone();
    const alone = await mount({ title: "Acme" });
    await expect.element(alone.getByText("Acme")).toBeVisible();
    await cleanup();

    const both = await mount({ title: "Acme", phone_title: "Home" });
    await expect.element(both.getByText("Home")).toBeVisible();
    await expect.element(both.getByText("Acme")).not.toBeVisible();
    await cleanup();

    await desktop();
    const wide = await mount({ title: "Acme", phone_title: "Home" });
    await expect.element(wide.getByText("Acme")).toBeVisible();
    await expect.element(wide.getByText("Home")).not.toBeVisible();
  });
});

describe("TopBar account slot", () => {
  test("a pending account holds the avatar's room empty, so the bar keeps its row", async () => {
    await desktop();
    const screen = await mount({ title: "Acme", account: "pending" });
    expect(screen.getByRole("button").elements()).toHaveLength(0);
    const room = header()?.querySelector("span[aria-hidden='true']");
    expect(room?.getBoundingClientRect().width).toBe(32);
  });

  test("a pending account alone does not keep the bar's row away: it draws", async () => {
    await desktop();
    await mount({ account: "pending" });
    expect(getComputedStyle(header() as HTMLElement).display).not.toBe("none");
  });

  test("signed_out draws in the account's slot, and an account replaces it", async () => {
    await desktop();
    const out = await mount({
      signed_out: <a href="/login">Log in</a>,
    });
    await expect
      .element(out.getByRole("link", { name: "Log in" }))
      .toBeVisible();
    await cleanup();

    const signed_in = await mount({
      signed_out: <a href="/login">Log in</a>,
      account: { name: "Amara Lindqvist", menu: null },
    });
    await expect
      .element(signed_in.getByRole("button", { name: "Amara Lindqvist" }))
      .toBeVisible();
    expect(
      signed_in.getByRole("link", { name: "Log in" }).elements()
    ).toHaveLength(0);
  });
});

import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { type Locator, page } from "vitest/browser";
import { AppShell } from "./app-shell";
import { RouteProgress } from "./top-bar";

const account = { name: "Amara Lindqvist", menu: null };

type Bar = Parameters<typeof AppShell>[0]["bar"];

const mount = (bar: Bar, collapsed = false, lead?: ReactNode) =>
  render(
    <MemoryRouter>
      <AppShell
        brand={<span>Mark</span>}
        groups={[{ items: [{ label: "Banking", to: "/banking" }] }]}
        account={account}
        bar={bar}
        collapsed={collapsed}
        onCollapsedChange={() => {}}
      >
        {lead}
        <h1>Page</h1>
      </AppShell>
    </MemoryRouter>
  );

// vitest's browser default: a width set here would otherwise reach the next file
afterEach(async () => {
  await cleanup();
  await page.viewport(414, 896);
});

const header = () => document.querySelector("header") as HTMLElement;
const top = (el: Element) => el.getBoundingClientRect().top;
// the grid's first row track: the bar's 4rem, or the whole page once it leaves
const first_row = () =>
  Number.parseFloat(
    getComputedStyle(header().parentElement as HTMLElement).gridTemplateRows
  );

describe("AppShell's bar", () => {
  test("an empty bar draws no row from 768px: the page starts at the top", async () => {
    await page.viewport(1280, 800);
    const screen = await mount({});
    await expect.element(screen.getByRole("heading")).toBeVisible();
    expect(getComputedStyle(header()).display).toBe("none");
    expect(top(screen.getByRole("main").element())).toBe(0);
  });

  test("an empty bar stays under 768px, with the menu button and the phone title", async () => {
    await page.viewport(375, 800);
    const screen = await mount({ phone_title: "Banking" });
    const bar = screen.getByRole("banner");
    await expect
      .element(bar.getByRole("button", { name: "Menu" }))
      .toBeVisible();
    await expect.element(bar.getByText("Banking")).toBeVisible();
    expect(top(screen.getByRole("main").element())).toBe(64);
  });

  test("a phone title alone is not content from 768px, a title is", async () => {
    await page.viewport(1440, 900);
    await mount({ phone_title: "Banking" });
    expect(getComputedStyle(header()).display).toBe("none");
    await cleanup();
    const titled = await mount({ title: "Acme" });
    await expect.element(titled.getByRole("banner")).toBeVisible();
    await expect.element(titled.getByText("Acme")).toBeVisible();
    expect(top(titled.getByRole("main").element())).toBe(64);
  });

  test.for<[string, Bar, (bar: Locator) => Locator]>([
    [
      "crumbs",
      { crumbs: [{ label: "Banking" }] },
      (bar) => bar.getByRole("navigation", { name: "Breadcrumb" }),
    ],
    [
      "actions",
      { actions: <button type="button">Add</button> },
      (bar) => bar.getByRole("button", { name: "Add" }),
    ],
    [
      "secondary",
      { secondary: <button type="button">Bell</button> },
      (bar) => bar.getByRole("button", { name: "Bell" }),
    ],
  ])("%s alone keep the bar at 1440", async ([, bar, own_slot]) => {
    await page.viewport(1440, 900);
    const screen = await mount(bar);
    const banner = screen.getByRole("banner");
    await expect.element(banner).toBeVisible();
    await expect.element(own_slot(banner)).toBeVisible();
    expect(top(screen.getByRole("main").element())).toBe(64);
  });

  // the slots share one emptiness check, so each empty value runs on `title`;
  // `secondary` is read on its own, so it keeps one case.
  test.for([
    ...[false, null, ""].map((empty) => [
      `title ${JSON.stringify(empty)}`,
      { title: empty },
    ]),
    ["secondary false", { secondary: false }],
    ["crumbs []", { crumbs: [] }],
  ])("an empty %s draws nothing, so no bar at 1440", async ([, bar]) => {
    await page.viewport(1440, 900);
    const screen = await mount(bar as Bar);
    expect(getComputedStyle(header()).display).toBe("none");
    expect(top(screen.getByRole("main").element())).toBe(0);
  });

  test("the bar goes at 768px and stays at 767px", async () => {
    await page.viewport(767, 800);
    const narrow = await mount({});
    expect(getComputedStyle(header()).display).not.toBe("none");
    expect(top(narrow.getByRole("main").element())).toBe(64);
    expect(first_row()).toBe(64);
    await cleanup();
    await page.viewport(768, 800);
    const wide = await mount({});
    expect(getComputedStyle(header()).display).toBe("none");
    expect(top(wide.getByRole("main").element())).toBe(0);
    expect(first_row()).toBeGreaterThan(64);
  });

  test("the sidebar's head keeps 4rem without a bar", async () => {
    await page.viewport(1440, 900);
    const screen = await mount({});
    const head = screen.getByText("Mark").element().closest("aside")
      ?.firstElementChild as HTMLElement;
    expect(head.getBoundingClientRect().height).toBe(64);
  });

  test.for<[string, boolean, number]>([
    ["open", false, 256],
    ["collapsed", true, 56],
  ])(
    "a RouteProgress child sits over the page's column at the top, %s sidebar, with no bar",
    async ([, collapsed, sidebar]) => {
      await page.viewport(1440, 900);
      const screen = await mount({}, collapsed, <RouteProgress value={40} />);
      const line = screen.getByRole("progressbar", { name: "Loading page" });
      await expect.element(line).toHaveAttribute("aria-valuenow", "40");
      await expect.element(line).toBeVisible();
      const box = line.element().getBoundingClientRect();
      expect(box.top).toBe(0);
      expect(box.left).toBe(sidebar);
      expect(box.right).toBe(1440);
    }
  );

  test("under 768px there is one line, across the frame's top edge", async () => {
    await page.viewport(375, 800);
    const screen = await mount({}, false, <RouteProgress value={40} />);
    const lines = screen.getByRole("progressbar").elements();
    expect(lines).toHaveLength(1);
    expect(lines[0].getBoundingClientRect().top).toBe(0);
  });

  test("progress in the bar alone does not keep the bar at 1440", async () => {
    await page.viewport(1440, 900);
    await mount({ progress: 40 });
    expect(getComputedStyle(header()).display).toBe("none");
  });
});

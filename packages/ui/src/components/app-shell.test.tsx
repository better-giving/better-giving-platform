import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, test } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { AppShell } from "./app-shell";

const account = { name: "Amara Lindqvist", menu: null };

type Bar = Parameters<typeof AppShell>[0]["bar"];

const mount = (bar: Bar, collapsed = false) =>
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

  test.for<[string, Bar]>([
    ["crumbs", { crumbs: [{ label: "Banking" }] }],
    ["actions", { actions: <button type="button">Add</button> }],
    ["secondary", { secondary: <button type="button">Bell</button> }],
  ])("%s alone keep the bar at 1440", async ([, bar]) => {
    await page.viewport(1440, 900);
    const screen = await mount(bar);
    await expect.element(screen.getByRole("banner")).toBeVisible();
    expect(top(screen.getByRole("main").element())).toBe(64);
  });

  test.for(
    [[], false, null, ""].flatMap((empty) => [
      ["title", { title: empty }],
      ["actions", { actions: empty }],
      ["secondary", { secondary: empty }],
      ["crumbs", { crumbs: [] }],
    ])
  )("an empty %s draws nothing, so no bar at 1440", async ([, bar]) => {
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

  test("under 768px the bar holds the line, and there is one", async () => {
    await page.viewport(375, 800);
    const screen = await mount({ progress: 40 });
    const bar = screen.getByRole("banner");
    await expect.element(bar.getByRole("progressbar")).toBeVisible();
    expect(screen.getByRole("progressbar").elements()).toHaveLength(1);
  });

  test.for<[string, boolean, number]>([
    ["open", false, 256],
    ["collapsed", true, 56],
  ])(
    "the route-load line sits over the page's column at the top, %s sidebar",
    async ([, collapsed, sidebar]) => {
      await page.viewport(1440, 900);
      const screen = await mount({ progress: 40 }, collapsed);
      const line = screen.getByRole("progressbar", { name: "Loading page" });
      await expect.element(line).toHaveAttribute("aria-valuenow", "40");
      await expect.element(line).toBeVisible();
      const box = (
        line.element().parentElement as HTMLElement
      ).getBoundingClientRect();
      expect(box.top).toBe(0);
      expect(box.left).toBe(sidebar);
      expect(box.right).toBe(1440);
    }
  );

  test("under 768px the empty bar's line is the only one, not the page-top line", async () => {
    await page.viewport(767, 800);
    const screen = await mount({ progress: 40 });
    const lines = screen.getByRole("progressbar").elements();
    expect(lines).toHaveLength(1);
    expect(header().contains(lines[0])).toBe(true);
  });
});

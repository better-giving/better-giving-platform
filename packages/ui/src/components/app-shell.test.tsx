import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { AppShell } from "./app-shell";
import { RouteProgress } from "./top-bar";

const account = { name: "Amara Lindqvist", menu: null };

type Shell = Partial<Parameters<typeof AppShell>[0]>;

const mount = (props: Shell = {}, lead?: ReactNode) =>
  render(
    <MemoryRouter>
      <AppShell
        brand={<span>Mark</span>}
        groups={[{ items: [{ label: "Banking", to: "/banking" }] }]}
        account={account}
        collapsed={false}
        onCollapsedChange={() => {}}
        {...props}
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
// the grid's first row track: the bar's 4rem, or the whole page from 768px
const first_row = () =>
  Number.parseFloat(
    getComputedStyle(header().parentElement as HTMLElement).gridTemplateRows
  );

describe("AppShell's bar", () => {
  test.for([1280, 1440])(
    "there is no bar at %ipx, a phone title or not: the page starts at the top",
    async (w) => {
      await page.viewport(w, 800);
      const screen = await mount({ phone_title: "Banking" });
      await expect.element(screen.getByRole("heading")).toBeVisible();
      expect(getComputedStyle(header()).display).toBe("none");
      expect(top(screen.getByRole("main").element())).toBe(0);
    }
  );

  test("under 768px it holds the menu button and the phone title", async () => {
    await page.viewport(375, 800);
    const screen = await mount({ phone_title: "Banking" });
    const bar = screen.getByRole("banner");
    await expect
      .element(bar.getByRole("button", { name: "Menu" }))
      .toBeVisible();
    await expect.element(bar.getByText("Banking")).toBeVisible();
    expect(top(screen.getByRole("main").element())).toBe(64);
  });

  test.for([undefined, null, false, ""])(
    "an empty phone title (%j) draws nothing beside the menu button",
    async (phone_title) => {
      await page.viewport(375, 800);
      const screen = await mount({ phone_title });
      await expect
        .element(screen.getByRole("banner").getByRole("button"))
        .toBeVisible();
      expect(header().children).toHaveLength(1);
    }
  );

  test("the bar goes at 768px and stays at 767px", async () => {
    await page.viewport(767, 800);
    const narrow = await mount();
    expect(getComputedStyle(header()).display).not.toBe("none");
    expect(top(narrow.getByRole("main").element())).toBe(64);
    expect(first_row()).toBe(64);
    await cleanup();
    await page.viewport(768, 800);
    const wide = await mount();
    expect(getComputedStyle(header()).display).toBe("none");
    expect(top(wide.getByRole("main").element())).toBe(0);
    expect(first_row()).toBeGreaterThan(64);
  });

  test("the sidebar's head keeps 4rem without a bar", async () => {
    await page.viewport(1440, 900);
    const screen = await mount();
    const head = screen.getByText("Mark").element().closest("aside")
      ?.firstElementChild as HTMLElement;
    expect(head.getBoundingClientRect().height).toBe(64);
  });

  test.for<[string, boolean, number]>([
    ["open", false, 256],
    ["collapsed", true, 56],
  ])(
    "a RouteProgress child sits over the page's column at the top, %s sidebar",
    async ([, collapsed, sidebar]) => {
      await page.viewport(1440, 900);
      const screen = await mount({ collapsed }, <RouteProgress value={40} />);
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
    const screen = await mount({}, <RouteProgress value={40} />);
    const lines = screen.getByRole("progressbar").elements();
    expect(lines).toHaveLength(1);
    expect(lines[0].getBoundingClientRect().top).toBe(0);
  });
});

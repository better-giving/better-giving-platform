import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, test } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { AppShell } from "./app-shell";

const account = { name: "Amara Lindqvist", menu: null };

type Bar = Parameters<typeof AppShell>[0]["bar"];

const mount = (bar: Bar) =>
  render(
    <MemoryRouter>
      <AppShell
        brand={<span>Mark</span>}
        groups={[{ items: [{ label: "Banking", to: "/banking" }] }]}
        account={account}
        bar={bar}
        collapsed={false}
        onCollapsedChange={() => {}}
      >
        <h1>Page</h1>
      </AppShell>
    </MemoryRouter>
  );

afterEach(cleanup);

const header = () => document.querySelector("header") as HTMLElement;
const top = (el: Element) => el.getBoundingClientRect().top;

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

  test.for([[], false, null, ""])(
    "a title or actions of %j draws nothing, so no bar at 1440",
    async (empty) => {
      await page.viewport(1440, 900);
      await mount({ actions: empty, secondary: empty, crumbs: [] });
      expect(getComputedStyle(header()).display).toBe("none");
    }
  );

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

  test("the route-load line shows at the top of the page with no bar", async () => {
    await page.viewport(1440, 900);
    const screen = await mount({ progress: 40 });
    const line = screen.getByRole("progressbar", { name: "Loading page" });
    await expect.element(line).toHaveAttribute("aria-valuenow", "40");
    await expect.element(line).toBeVisible();
    expect(top(line.element())).toBe(0);
  });
});

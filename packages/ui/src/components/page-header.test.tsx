import { Tabs as Ark } from "@ark-ui/react/tabs";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Badge } from "./badge";
import { Button } from "./button";
import { MenuItem } from "./menu";
import { PageHeader } from "./page-header";
import type { Crumb } from "./top-bar";

const parents: [Crumb, ...Crumb[]] = [{ label: "Programs", to: "/programs" }];

function At() {
  return <p data-testid="at">{useLocation().pathname}</p>;
}

const tab_list = (
  <Ark.List>
    <Ark.Trigger value="a">Alpha</Ark.Trigger>
    <Ark.Trigger value="b">Beta</Ark.Trigger>
  </Ark.List>
);

const mount = (ui: React.ReactNode) =>
  render(
    <MemoryRouter>
      {ui}
      <At />
    </MemoryRouter>
  );

// the file's viewport is whatever the runner starts with; each test sets the
// one it means and the original comes back after
let before = { width: 0, height: 0 };
beforeEach(() => {
  before = { width: window.innerWidth, height: window.innerHeight };
});
afterEach(() => page.viewport(before.width, before.height));

describe("PageHeader on a page with a sidebar entry", () => {
  test("with no actions or tabs it is only a hidden h1, no header", async () => {
    await page.viewport(1024, 800);
    const screen = await mount(<PageHeader title="Donations" />);
    const h1 = screen.getByRole("heading", { level: 1 });
    await expect.element(h1).toHaveTextContent("Donations");
    expect(h1.element().className).toContain("sr-only");
    expect(screen.getByRole("banner").query()).toBeNull();
    expect(screen.container.querySelector("header")).toBeNull();
    expect(screen.container.querySelector("nav")).toBeNull();
  });

  test("with actions it keeps the h1 hidden and draws the header", async () => {
    await page.viewport(1024, 800);
    const screen = await mount(
      <PageHeader
        title="Donations"
        primary={<Button variant="primary">Export</Button>}
      />
    );
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.element().className).toContain("sr-only");
    expect(screen.container.querySelector("header")).not.toBeNull();
    await expect
      .element(screen.getByRole("button", { name: "Export" }))
      .toBeVisible();
  });

  test("tabs alone make the header, under the hidden h1", async () => {
    await page.viewport(1024, 800);
    const screen = await mount(
      <Ark.Root defaultValue="a">
        <PageHeader title="Settings" tabs={tab_list} />
      </Ark.Root>
    );
    expect(screen.container.querySelector("header")).not.toBeNull();
    await expect
      .element(screen.getByRole("tab", { name: "Beta" }))
      .toBeVisible();
    expect(
      screen.getByRole("heading", { level: 1 }).element().className
    ).toContain("sr-only");
  });
});

describe("PageHeader secondary actions", () => {
  const onSelect = vi.fn();
  const secondary = [
    { label: "Download CSV", onSelect },
    { label: "Open docs", href: "https://example.com/docs" },
    { label: "Settings", to: "/settings" },
  ];

  test("from 640px they are buttons and there is no More menu", async () => {
    await page.viewport(1024, 800);
    const screen = await mount(
      <PageHeader title="Donations" secondary={secondary} />
    );
    await expect
      .element(screen.getByRole("button", { name: "Download CSV" }))
      .toBeVisible();
    expect(
      screen
        .getByRole("link", { name: "Open docs" })
        .element()
        .getAttribute("href")
    ).toBe("https://example.com/docs");
    expect(
      screen
        .getByRole("link", { name: "Settings" })
        .element()
        .getAttribute("href")
    ).toBe("/settings");
    expect(
      screen.getByRole("button", { name: "More actions" }).query()
    ).toBeNull();
  });

  test("an onSelect button fires it", async () => {
    await page.viewport(1024, 800);
    onSelect.mockClear();
    const screen = await mount(
      <PageHeader title="Donations" secondary={secondary} />
    );
    await screen.getByRole("button", { name: "Download CSV" }).click();
    expect(onSelect).toHaveBeenCalledOnce();
  });

  test("a `to` button navigates in-app", async () => {
    await page.viewport(1024, 800);
    const screen = await mount(
      <PageHeader title="Donations" secondary={secondary} />
    );
    await screen.getByRole("link", { name: "Settings" }).click();
    await expect
      .element(screen.getByTestId("at"))
      .toHaveTextContent("/settings");
  });

  test("under 640px they fold into the More menu, with their own variants", async () => {
    await page.viewport(375, 800);
    onSelect.mockClear();
    const screen = await mount(
      <PageHeader title="Donations" secondary={secondary} />
    );
    // the buttons stay in the DOM but display:none, out of the a11y tree
    expect(
      screen.getByRole("button", { name: "Download CSV" }).query()
    ).toBeNull();
    await screen.getByRole("button", { name: "More actions" }).click();
    await expect
      .element(screen.getByRole("menuitem", { name: "Open docs" }))
      .toBeVisible();
    const docs = screen.getByRole("menuitem", { name: "Open docs" }).element();
    expect((docs.closest("a") ?? docs).getAttribute("href")).toBe(
      "https://example.com/docs"
    );
    const settings = screen
      .getByRole("menuitem", { name: "Settings" })
      .element();
    expect((settings.closest("a") ?? settings).getAttribute("href")).toBe(
      "/settings"
    );
    await screen.getByRole("menuitem", { name: "Download CSV" }).click();
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledOnce());
  });

  test("a `to` row in the menu navigates in-app", async () => {
    await page.viewport(375, 800);
    const screen = await mount(
      <PageHeader title="Donations" secondary={secondary} />
    );
    await screen.getByRole("button", { name: "More actions" }).click();
    await screen.getByRole("menuitem", { name: "Settings" }).click();
    await expect
      .element(screen.getByTestId("at"))
      .toHaveTextContent("/settings");
  });

  test("`more` alone draws the menu at any width, named by more_label", async () => {
    await page.viewport(1024, 800);
    const screen = await mount(
      <PageHeader
        title="Donations"
        more_label="Page options"
        more={<MenuItem value="archive">Archive</MenuItem>}
      />
    );
    await screen.getByRole("button", { name: "Page options" }).click();
    await expect
      .element(screen.getByRole("menuitem", { name: "Archive" }))
      .toBeVisible();
  });
});

describe("PageHeader on a nested page", () => {
  test("badge and description render beside and under the trail", async () => {
    await page.viewport(1024, 800);
    const screen = await mount(
      <PageHeader
        parents={parents}
        title="Edit milestone"
        badge={<Badge>Draft</Badge>}
        description="Last saved yesterday"
      />
    );
    await expect.element(screen.getByText("Draft")).toBeVisible();
    await expect
      .element(screen.getByText("Last saved yesterday"))
      .toBeVisible();
    // the badge sits on the h1's row, the description under the trail
    const h1 = screen.getByRole("heading", { level: 1 }).element();
    const badge = screen.getByText("Draft").element();
    const note = screen.getByText("Last saved yesterday").element();
    expect(badge.getBoundingClientRect().left).toBeGreaterThan(
      h1.getBoundingClientRect().left
    );
    expect(note.getBoundingClientRect().top).toBeGreaterThan(
      h1.getBoundingClientRect().bottom - 1
    );
  });

  test("crumbs_label names the trail", async () => {
    await page.viewport(1024, 800);
    const screen = await mount(
      <PageHeader parents={parents} title="Edit" crumbs_label="Where you are" />
    );
    await expect
      .element(screen.getByRole("navigation", { name: "Where you are" }))
      .toBeVisible();
  });

  test("tabs sit under the trail in the header", async () => {
    await page.viewport(1024, 800);
    const screen = await mount(
      <Ark.Root defaultValue="a">
        <PageHeader parents={parents} title="Edit" tabs={tab_list} />
      </Ark.Root>
    );
    const h1 = screen.getByRole("heading", { level: 1 }).element();
    const tab = screen.getByRole("tab", { name: "Alpha" }).element();
    expect(tab.getBoundingClientRect().top).toBeGreaterThan(
      h1.getBoundingClientRect().bottom - 1
    );
  });
});

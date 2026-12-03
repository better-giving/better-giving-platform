import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { PageHeader } from "./page-header";
import type { Crumb } from "./top-bar";

const parents: [Crumb, ...Crumb[]] = [
  { label: "Programs", to: "/admin/9/programs" },
  { label: "Clean water for Turkana County", to: "/admin/9/programs/3" },
];

const mount = () =>
  render(
    <MemoryRouter initialEntries={["/admin/9/programs/3/milestones/1"]}>
      <PageHeader parents={parents} title="Edit milestone" />
    </MemoryRouter>
  );

describe("PageHeader on a nested page", () => {
  test("the trail is a navigation landmark labelled Breadcrumb", async () => {
    const screen = await mount();
    await expect
      .element(screen.getByRole("navigation", { name: "Breadcrumb" }))
      .toBeVisible();
    expect(screen.getByRole("listitem").elements()).toHaveLength(3);
  });

  test("every ancestor is a link to its own href", async () => {
    const screen = await mount();
    const links = screen.getByRole("link").elements();
    expect(links.map((x) => [x.textContent, x.getAttribute("href")])).toEqual([
      ["Programs", "/admin/9/programs"],
      ["Clean water for Turkana County", "/admin/9/programs/3"],
    ]);
  });

  test("the title is the page's h1, current and not a link", async () => {
    const screen = await mount();
    const h1 = screen.getByRole("heading", { level: 1 });
    await expect.element(h1).toHaveTextContent("Edit milestone");
    await expect.element(h1).toHaveAttribute("aria-current", "page");
    expect(h1.element().closest("a")).toBeNull();
  });

  test("in a narrow column a long title wraps, never widening the page", async () => {
    const screen = await render(
      <MemoryRouter>
        <div style={{ width: 300 }}>
          <PageHeader
            parents={[{ label: "Banking", to: "/admin/9/banking" }]}
            title="Add a new bank account for payouts to your nonprofit"
          />
          {/* one line of the same type, to measure the long title against */}
          <PageHeader
            parents={[{ label: "Banking", to: "/admin/9/banking" }]}
            title="Add"
          />
        </div>
      </MemoryRouter>
    );
    const [long, short] = [...screen.container.querySelectorAll("h1")];
    // clipping or ellipsis would also fit the column: only a wrap is taller
    expect(long.getBoundingClientRect().height).toBeGreaterThan(
      short.getBoundingClientRect().height * 1.5
    );
    expect(long.scrollWidth).toBeLessThanOrEqual(long.clientWidth);
    const link = screen.getByRole("link", { name: "Banking" }).nth(0).element();
    // a collapsed link has no overflow either
    expect(link.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(link.scrollWidth).toBeLessThanOrEqual(link.clientWidth);
    const nav = screen.getByRole("navigation").nth(0).element();
    expect(nav.getBoundingClientRect().width).toBeLessThanOrEqual(300);
  });
});

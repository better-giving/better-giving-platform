import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { Breadcrumb as RegistryBreadcrumb } from "./breadcrumb";

describe("the registry Breadcrumb without a heading", () => {
  const trail = [
    { label: "Programs", to: "/programs" },
    { label: "Docs", href: "https://example.org/docs" },
    { label: "Archive" },
    { label: "Edit milestone" },
  ];
  const mount_trail = (
    props: Partial<Parameters<typeof RegistryBreadcrumb>[0]> = {}
  ) =>
    render(
      <MemoryRouter>
        <RegistryBreadcrumb items={trail} {...props} />
      </MemoryRouter>
    );

  test("links `to` and `href` crumbs, leaves a bare crumb as text, and ends on the current page", async () => {
    const screen = await mount_trail();
    const links = screen.getByRole("link").elements();
    expect(links.map((x) => [x.textContent, x.getAttribute("href")])).toEqual([
      ["Programs", "/programs"],
      ["Docs", "https://example.org/docs"],
    ]);
    const archive = screen.getByText("Archive").element();
    expect(archive.tagName).toBe("SPAN");
    expect(archive.closest("a")).toBeNull();
    const current = screen.getByText("Edit milestone").element();
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(current.closest("a")).toBeNull();
    expect(screen.getByRole("heading").elements()).toHaveLength(0);
  });

  test("a row too narrow for its trail clips and ellipsizes the current page instead of wrapping", async () => {
    const screen = await render(
      <MemoryRouter>
        <div style={{ width: 240 }}>
          <RegistryBreadcrumb
            items={[
              { label: "Banking", to: "/banking" },
              { label: "Add a new bank account for payouts to your nonprofit" },
            ]}
          />
        </div>
      </MemoryRouter>
    );
    const current = screen
      .getByText("Add a new bank account for payouts to your nonprofit")
      .element();
    expect(getComputedStyle(current).textOverflow).toBe("ellipsis");
    expect(getComputedStyle(current).whiteSpace).toBe("nowrap");
    expect(current.scrollWidth).toBeGreaterThan(current.clientWidth);
    const row = screen.getByRole("list").element();
    expect(getComputedStyle(row).flexWrap).toBe("nowrap");
    expect(row.getBoundingClientRect().height).toBeLessThan(40);
  });

  test("`label` names the landmark and `classes` lands on the nav", async () => {
    const screen = await mount_trail({
      label: "You are here",
      classes: "probe-class",
    });
    const nav = screen.getByRole("navigation", { name: "You are here" });
    await expect.element(nav).toBeVisible();
    expect(nav.element().classList.contains("probe-class")).toBe(true);
    expect(
      screen.getByRole("navigation", { name: "Breadcrumb" }).query()
    ).toBeNull();
  });

  test.for<[string, unknown]>([
    ["null", null],
    ["false", false],
    ["an empty string", ""],
  ])("%s as heading draws no heading row", async ([, heading]) => {
    const screen = await mount_trail({ heading: heading as never });
    expect(screen.getByRole("listitem").elements()).toHaveLength(trail.length);
    await expect
      .element(screen.getByText("Edit milestone"))
      .toHaveAttribute("aria-current", "page");
  });

  test("a heading makes the trail its title: parents only, the heading last", async () => {
    const screen = await mount_trail({
      items: trail.slice(0, 3),
      heading: <h1 aria-current="page">Edit milestone</h1>,
    });
    expect(screen.getByRole("listitem").elements()).toHaveLength(4);
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toHaveTextContent("Edit milestone");
    expect(getComputedStyle(screen.getByRole("list").element()).flexWrap).toBe(
      "wrap"
    );
  });
});

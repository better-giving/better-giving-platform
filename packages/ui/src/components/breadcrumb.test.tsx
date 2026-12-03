import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { Breadcrumb as RegistryBreadcrumb } from "./breadcrumb";
import { Breadcrumb } from "./page-breadcrumb";

const items = [
  { label: "Programs", to: "/admin/9/programs" },
  { label: "Clean water for Turkana County", to: "/admin/9/programs/3" },
  { label: "Edit milestone" },
];

const mount = () =>
  render(
    <MemoryRouter initialEntries={["/admin/9/programs/3/milestones/1"]}>
      <Breadcrumb items={items} />
    </MemoryRouter>
  );

describe("Breadcrumb", () => {
  test("is a navigation landmark labelled Breadcrumb", async () => {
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

  test("the last item is the page's h1, current and not a link", async () => {
    const screen = await mount();
    const h1 = screen.getByRole("heading", { level: 1 });
    await expect.element(h1).toHaveTextContent("Edit milestone");
    await expect.element(h1).toHaveAttribute("aria-current", "page");
    expect(h1.element().closest("a")).toBeNull();
  });

  test("a `to` on the last item does not make it a link", async () => {
    const screen = await render(
      <MemoryRouter>
        <Breadcrumb
          items={[
            { label: "Campaigns", to: "/admin/9/campaigns" },
            { label: "Spring appeal", to: "/admin/9/campaigns/4" },
          ]}
        />
      </MemoryRouter>
    );
    expect(screen.getByRole("link").elements()).toHaveLength(1);
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toHaveTextContent("Spring appeal");
  });

  test("in a narrow column the ancestors keep their labels and a long current name wraps, never widening the page", async () => {
    const screen = await render(
      <MemoryRouter>
        <div style={{ width: 300 }}>
          <Breadcrumb
            items={[
              { label: "Banking", to: "/admin/9/banking" },
              { label: "Add a new bank account for payouts to your nonprofit" },
            ]}
          />
        </div>
      </MemoryRouter>
    );
    const link = screen.getByRole("link", { name: "Banking" }).element();
    expect(link.scrollWidth).toBeGreaterThan(0);
    expect(link.scrollWidth).toBeLessThanOrEqual(link.clientWidth);
    const h1 = screen.getByRole("heading", { level: 1 }).element();
    expect(h1.scrollWidth).toBeLessThanOrEqual(h1.clientWidth);
    expect(h1.getBoundingClientRect().height).toBeGreaterThan(20);
    const nav = screen.getByRole("navigation").element();
    expect(nav.getBoundingClientRect().width).toBeLessThanOrEqual(300);
  });

  test("the trail is 14px in the body face, and its chevron is 14px", async () => {
    const screen = await mount();
    const ol = screen.getByRole("list").element();
    expect(getComputedStyle(ol).fontSize).toBe("14px");
    const h1 = screen.getByRole("heading", { level: 1 }).element();
    expect(getComputedStyle(h1).fontSize).toBe("14px");
    expect(getComputedStyle(h1).fontWeight).toBe("600");
    // base.css gives every heading the display face; the trail's h1 takes the
    // body's back. a bare h1 proves the two faces differ in this harness
    const bare = document.body.appendChild(document.createElement("h1"));
    const display = getComputedStyle(bare).fontFamily;
    bare.remove();
    const body = getComputedStyle(document.body).fontFamily;
    expect(display).not.toBe(body);
    expect(getComputedStyle(h1).fontFamily).toBe(body);
    const chevron = ol.querySelector("svg") as SVGElement;
    expect(chevron.getBoundingClientRect().height).toBe(14);
  });
});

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

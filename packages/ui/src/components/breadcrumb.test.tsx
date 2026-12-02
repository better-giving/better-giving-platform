import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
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

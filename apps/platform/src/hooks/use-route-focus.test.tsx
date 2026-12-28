import {
  createMemoryRouter,
  createRoutesStub,
  Link,
  Outlet,
  RouterProvider,
  ScrollRestoration,
  useSearchParams,
} from "react-router";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { RouteModal } from "#/components/route-modal";
import { use_route_focus } from "./use-route-focus";

function Shell() {
  use_route_focus();
  return (
    <>
      <h1>layout heading</h1>
      <nav>
        <Link to="/b">to b</Link>
        <Link to="/a?tab=2">tab 2</Link>
        <Link to="/a/edit">edit</Link>
        <Link to="/b" preventScrollReset>
          b in place
        </Link>
        <Link to="/b#section">b section</Link>
        <Link to="/b#missing">b missing</Link>
      </nav>
      <main>
        <Outlet />
      </main>
    </>
  );
}

function PageA() {
  const [params] = useSearchParams();
  return (
    <>
      <h1>page a</h1>
      <p>tab {params.get("tab") ?? "1"} open</p>
      <Outlet />
    </>
  );
}

const Stub = createRoutesStub([
  {
    Component: Shell,
    children: [
      {
        path: "/a",
        Component: PageA,
        children: [
          {
            path: "edit",
            Component: () => (
              <RouteModal title="edit a">
                <button type="button">save</button>
              </RouteModal>
            ),
          },
        ],
      },
      {
        path: "/b",
        Component: () => (
          <>
            <h1>page b</h1>
            <section id="section">
              <h2>section</h2>
            </section>
          </>
        ),
      },
    ],
  },
]);

// effects and ark's deferred focus moves land within a frame of the commit
const settle = () =>
  new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));

/** with the scroll restoration the app has, and a page taller than the window */
async function setup_scrolling() {
  // positions from an earlier test would stand in for this one's
  sessionStorage.setItem("scroll", "{}");
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Shell />
            <ScrollRestoration storageKey="scroll" />
          </>
        ),
        children: [
          { path: "/a", Component: () => <h1>page a</h1> },
          {
            path: "/tall",
            Component: () => (
              <>
                <h1>page tall</h1>
                <div className="h-[200vh]" />
                <h2 id="section">section</h2>
                <div className="h-[300vh]" />
              </>
            ),
          },
        ],
      },
    ],
    { initialEntries: ["/a"] }
  );
  onTestFinished(() => {
    router.dispose();
    window.scrollTo(0, 0);
  });
  const screen = await render(<RouterProvider router={router} />);
  return {
    go: (to: string) => router.navigate(to),
    back: () => router.navigate(-1),
    section: screen.getByRole("heading", { name: "section" }),
    page_a: screen.getByRole("heading", { name: "page a" }),
  };
}

describe("use_route_focus", () => {
  test("a keyboard navigation to a new page focuses its heading, without a ring", async () => {
    const screen = await render(<Stub initialEntries={["/a"]} />);
    await expect
      .element(screen.getByRole("heading", { name: "page a" }))
      .toBeVisible();
    expect(document.activeElement).toBe(document.body);

    (
      screen.getByRole("link", { name: "to b" }).element() as HTMLElement
    ).focus();
    await userEvent.keyboard("{Enter}");

    const heading = screen.getByRole("heading", { name: "page b" });
    await expect.element(heading).toHaveFocus();
    expect(heading.element().matches(":focus-visible")).toBe(true);
    expect(getComputedStyle(heading.element()).outlineStyle).toBe("none");
  });

  test("a navigation to a #hash focuses the element it names, without a ring", async () => {
    const screen = await render(<Stub initialEntries={["/a"]} />);

    await screen.getByRole("link", { name: "b section" }).click();

    await expect
      .element(screen.getByRole("heading", { name: "page b" }))
      .toBeVisible();
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("section"));
    expect(getComputedStyle(document.activeElement!).outlineStyle).toBe("none");
  });

  test("a navigation to a #hash lands on the element it names", async () => {
    const at = await setup_scrolling();

    await at.go("/tall#section");

    await expect.element(at.section).toHaveFocus();
    expect(at.section.element().getBoundingClientRect().top).toBeCloseTo(0, 0);
  });

  test("Back to a #hash returns to where the page was left, with focus on the element", async () => {
    const at = await setup_scrolling();
    await at.go("/tall#section");
    await expect.element(at.section).toHaveFocus();
    window.scrollTo(0, document.documentElement.scrollHeight);
    const left = window.scrollY;
    await expect.element(at.section).not.toBeInViewport();
    await at.go("/a");
    await expect.element(at.page_a).toHaveFocus();

    await at.back();

    await expect.element(at.section).toHaveFocus();
    expect(window.scrollY).toBe(left);
  });

  test("a #hash naming no element falls back to the page heading", async () => {
    const screen = await render(<Stub initialEntries={["/a"]} />);

    await screen.getByRole("link", { name: "b missing" }).click();

    await expect
      .element(screen.getByRole("heading", { name: "page b" }))
      .toHaveFocus();
  });

  test("the page heading inside main wins over one outside it", async () => {
    const screen = await render(<Stub initialEntries={["/a"]} />);

    await screen.getByRole("link", { name: "to b" }).click();

    await expect
      .element(screen.getByRole("heading", { name: "page b" }))
      .toHaveFocus();
  });

  test("a search-param change keeps focus where it was", async () => {
    const screen = await render(<Stub initialEntries={["/a"]} />);
    const tab = screen.getByRole("link", { name: "tab 2" });

    await tab.click();

    await expect.element(screen.getByText("tab 2 open")).toBeVisible();
    await settle();
    await expect.element(tab).toHaveFocus();
  });

  test("a preventScrollReset navigation keeps focus where it was", async () => {
    const screen = await render(<Stub initialEntries={["/a"]} />);
    const link = screen.getByRole("link", { name: "b in place" });

    await link.click();

    await expect
      .element(screen.getByRole("heading", { name: "page b" }))
      .toBeVisible();
    await settle();
    await expect.element(link).toHaveFocus();
  });

  test("a child route's dialog keeps focus, then hands it back to its trigger", async () => {
    const screen = await render(<Stub initialEntries={["/a"]} />);
    const trigger = screen.getByRole("link", { name: "edit" });

    await trigger.click();

    const dialog = screen.getByRole("dialog", { name: "edit a" });
    await expect.element(dialog).toBeVisible();
    await expect
      .poll(() => dialog.element().contains(document.activeElement))
      .toBe(true);
    await settle();
    expect(dialog.element().contains(document.activeElement)).toBe(true);

    await vi.waitFor(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      expect(dialog.query()).toBeNull();
    });
    await settle();
    await expect.element(trigger).toHaveFocus();
  });
});

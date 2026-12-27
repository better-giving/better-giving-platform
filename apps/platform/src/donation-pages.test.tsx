import {
  createBrowserRouter,
  Link,
  Outlet,
  redirect,
  useLocation,
} from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

vi.mock("./when-idle", () => ({ when_idle: (fn: () => void) => fn() }));

import { accept_earlier } from "#/__tests__/fixtures/accept-earlier";
import { open_donation_page, useConsent } from "./use-consent";

const chat = "/scripts/intercom.js";
const tools = [
  "//js-eu1.hs-scripts.com/24900163.js",
  "/scripts/gtm-init.js",
  "/scripts/hotjar-tracking.js",
  "/scripts/linkedin-tracking.js",
  "/scripts/meta-pixel.js",
  "/scripts/twitter-conversion-tracking.js",
];

function Root() {
  useConsent(true);
  return (
    <>
      <Link to="/marketplace">Marketplace</Link>
      <Link to="/donate/7">Donate</Link>
      <Link to="/donate-fund/7">Moved</Link>
      <Link to="/forms/7">Embedded form</Link>
      <Link to="/donate-widget/7">Widget</Link>
      <Link to="/campaigns/7/donate">Slow donate</Link>
      <Link to="/blog">Slow blog</Link>
      <Link to="/donate/404?utm_campaign=Giving%20Tuesday">Missing</Link>
      <Outlet />
    </>
  );
}

function Page() {
  return <h1>{useLocation().pathname}</h1>;
}

describe("donation pages after Accept all", () => {
  let router: ReturnType<typeof createBrowserRouter>;
  /** every script asked for; none is added to the page, so no vendor runs */
  let scripts: Set<string>;
  /** every full page load asked for; each is stopped, or it would unload the test */
  let page_loads: string[];
  let finish_slow_page: () => void;
  let slow_page: Promise<null>;

  const on_navigate = (e: any) => {
    if (e.destination.sameDocument) return;
    const { pathname, search } = new URL(e.destination.url);
    page_loads.push(`${e.navigationType} ${pathname}${search}`);
    e.preventDefault();
  };

  /** past the renders and effects an answer sets off, where a tool would start */
  const settled = () => new Promise((done) => setTimeout(done, 100));

  const open = (path: string) => {
    window.history.replaceState({}, "", path);
    router = createBrowserRouter([
      {
        Component: Root,
        ErrorBoundary: Root,
        middleware: [open_donation_page],
        HydrateFallback: () => null,
        children: [
          {
            path: "/donate-fund/7",
            loader: () => redirect("/donate/7?programId=3"),
          },
          {
            path: "/donate/404",
            loader: () => {
              throw new Response(null, { status: 404 });
            },
            Component: Page,
          },
          {
            path: "/campaigns/7/donate",
            loader: () => slow_page,
            Component: Page,
          },
          { path: "/blog", loader: () => slow_page, Component: Page },
          { path: "*", Component: Page },
        ],
      },
    ]);
    return render(<RouterProvider router={router} />);
  };

  beforeEach(() => {
    scripts = new Set();
    page_loads = [];
    slow_page = new Promise((done) => {
      finish_slow_page = () => done(null);
    });
    // the notice hides from an automated browser
    vi.spyOn(Navigator.prototype, "webdriver", "get").mockReturnValue(false);
    const append = document.head.appendChild.bind(document.head);
    vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
      if (!(node instanceof HTMLScriptElement)) return append(node);
      scripts.add(node.getAttribute("src") ?? "");
      return node;
    });
    vi.spyOn(window, "stop").mockImplementation(() => {});
    (window as any).navigation.addEventListener("navigate", on_navigate);
  });

  afterEach(async () => {
    await cleanup();
    router.dispose();
    (window as any).navigation.removeEventListener("navigate", on_navigate);
    vi.restoreAllMocks();
    const { reset } = await import("vanilla-cookieconsent");
    reset(true);
    delete (window as { dataLayer?: unknown }).dataLayer;
    window.history.replaceState({}, "", "/");
  });

  it.each([
    "/Donate/7/",
    "/org/red-cross/winter-coats",
    "/about-us",
    "/donations/7",
  ])("loads the chat and no tool on %s", async (path) => {
    const screen = await open(path);
    await screen.getByRole("button", { name: "Accept all" }).first().click();

    await vi.waitFor(() => expect(scripts).toContain(chat));
    await settled();
    expect([...scripts]).toEqual([chat]);
  });

  it("starts no tool when the answer comes while a donation page is opening", async () => {
    const screen = await open("/marketplace");
    await screen.getByRole("link", { name: "Slow donate" }).click();
    await screen.getByRole("button", { name: "Accept all" }).first().click();
    await vi.waitFor(() => expect(scripts).toContain(chat));

    finish_slow_page();
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toHaveTextContent("/campaigns/7/donate");
    await settled();
    expect([...scripts]).toEqual([chat]);
  });

  it("loads the chat and no tool on a donation page for a visitor who accepted earlier", async () => {
    accept_earlier();
    await open("/donate/7");

    await vi.waitFor(() => expect(scripts).toContain(chat));
    await settled();
    expect([...scripts]).toEqual([chat]);
  });

  it("starts no tool for a visitor who rejects, and opens a donation page in place", async () => {
    const screen = await open("/marketplace");
    await screen.getByRole("button", { name: "Reject all" }).first().click();
    await vi.waitFor(() => expect(scripts).toContain(chat));
    await settled();
    expect([...scripts]).toEqual([chat]);

    await screen.getByRole("link", { name: "Donate", exact: true }).click();
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toHaveTextContent("/donate/7");
  });

  // last in the file: the tools stay started for as long as its document lives
  it("starts the tools after leaving a donation page, and gives the next one a new document", async () => {
    const screen = await open("/marketplace");
    const click = (name: string) =>
      screen.getByRole("link", { name, exact: true }).click();
    const heading = screen.getByRole("heading", { level: 1 });

    await click("Donate");
    await expect.element(heading).toHaveTextContent("/donate/7");
    await screen.getByRole("button", { name: "Accept all" }).first().click();
    await vi.waitFor(() => expect(scripts).toContain(chat));

    // the error page mounts the root again, and the answer has to survive it
    await click("Missing");
    await expect.element(heading).not.toBeInTheDocument();

    // back to a donation page, so one mount sees the whole leave below
    await click("Donate");
    await expect.element(heading).toHaveTextContent("/donate/7");
    await click("Slow blog");
    await settled();
    expect([...scripts]).toEqual([chat]);

    finish_slow_page();
    await expect.element(heading).toHaveTextContent("/blog");
    await vi.waitFor(() =>
      expect([...scripts].sort()).toEqual([...tools, chat].sort())
    );
    await click("Marketplace");
    await expect.element(heading).toHaveTextContent("/marketplace");

    // a tool counts page views by replacing this
    const page_view_hook = vi.spyOn(window.history, "pushState");
    const scrolls = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    for (const [go, load] of [
      [() => click("Donate"), "reload /donate/7"],
      [() => click("Moved"), "reload /donate/7?programId=3"],
      [() => click("Embedded form"), "reload /forms/7"],
      [() => click("Widget"), "reload /donate-widget/7"],
      [
        // back to the missing page
        async () => window.history.go(-7),
        "reload /donate/404?utm_campaign=Giving%20Tuesday",
      ],
    ] as const) {
      page_loads = [];
      await go();
      await vi.waitFor(() => expect(page_loads).toEqual([load]));
      await expect.element(heading).toHaveTextContent("/marketplace");
    }
    expect(page_view_hook).not.toHaveBeenCalled();

    // the page moves only as it goes, never under a second press
    expect(scrolls).not.toHaveBeenCalled();
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    expect(scrolls).toHaveBeenCalledExactlyOnceWith(0, 0);

    // a page chosen while a donation page is still loading wins
    vi.mocked(window.stop).mockClear();
    await click("Slow blog");
    await expect.element(heading).toHaveTextContent("/blog");
    expect(window.stop).toHaveBeenCalledOnce();
  });
});

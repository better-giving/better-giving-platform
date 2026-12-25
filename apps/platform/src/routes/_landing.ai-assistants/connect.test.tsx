import { useEffect } from "react";
import {
  createBrowserRouter,
  Outlet,
  RouterProvider,
  ScrollRestoration,
  useLocation,
} from "react-router";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { CONNECTOR_GUIDE } from "#/routes/agents/connector";
import Page from "./route";

const start = window.location.pathname;
let dispose = () => {};

afterEach(() => {
  dispose();
  window.history.replaceState(null, "", start);
  window.scrollTo(0, 0);
});

// the browser's own router and scroll restoration, as the page has: the panels
// hang on the real address, and the router reacts to the same hash changes
const setup = async () => {
  // the router keeps scroll positions from one test to the next, unless it
  // finds stored ones
  sessionStorage.setItem("scroll", "{}");
  let drawn_hash: string | undefined;
  // last on the page, so its effect runs after the ones that move the page
  const Drawn = () => {
    const { hash } = useLocation();
    useEffect(() => {
      drawn_hash = hash;
    }, [hash]);
    return null;
  };
  const router = createBrowserRouter([
    {
      element: (
        <>
          <Outlet />
          <ScrollRestoration storageKey="scroll" />
          <Drawn />
        </>
      ),
      children: [
        { path: "/away", element: <p>Another page</p> },
        {
          path: "*",
          element: (
            <>
              <Page />
              <div className="h-[200vh]" />
            </>
          ),
        },
      ],
    },
  ]);
  dispose = () => router.dispose();
  const screen = await render(<RouterProvider router={router} />);
  const tabs = screen.getByRole("navigation", { name: "Choose your app" });
  return {
    panel: (id: string) => screen.container.querySelector(`#${id}`)!,
    tab: (name: string) => tabs.getByRole("link", { name }),
    heading: (name: string) => screen.getByRole("heading", { name }),
    link: (name: string) => screen.getByRole("link", { name }),
    copy: screen.getByRole("button", { name: "Copy address" }),
    copied: screen.getByText("Copied to clipboard"),
    away: screen.getByText("Another page"),
    go: (to: string) => router.navigate(to),
    /** the router takes in a hash jump, then moves the page, a moment after the
     *  browser has jumped */
    settled: (hash: string) =>
      expect.poll(() => drawn_hash, { timeout: 5_000 }).toBe(hash),
  };
};

describe("Connect", () => {
  test("starts each app's steps where the assistants' guide does", async () => {
    const at = await setup();
    const address = "https://app.connect.better.giving/mcp";
    const first_link = (id: string) =>
      at.panel(id).querySelector("ol > li:first-child a")?.getAttribute("href");

    expect(at.panel("claude")).toMatchTextContent(address);
    expect(at.panel("gemini")).toMatchTextContent(address);
    expect(first_link("gemini")).toBe(
      "https://gemini.google.com/customize/connectors?mcp_url=https%3A%2F%2Fapp.connect.better.giving%2Fmcp"
    );
    for (const id of ["claude", "chatgpt", "gemini"]) {
      expect(CONNECTOR_GUIDE).toContain(first_link(id));
    }
  });

  test("Copy address copies the connector's address and says so", async () => {
    const write_text = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    const at = await setup();

    await at.copy.click();
    expect(write_text).toHaveBeenCalledWith(
      "https://app.connect.better.giving/mcp"
    );
    await expect.element(at.copied).toBeInTheDocument();
  });

  test("shows the app named in the address, and Claude when none is", async () => {
    const at = await setup();
    const apps = ["Claude", "ChatGPT", "Gemini"];
    const expect_only = async (shown: string) => {
      for (const app of apps) {
        if (app === shown) {
          await expect.element(at.heading(`Connect ${app}`)).toBeVisible();
          await expect
            .element(at.tab(app))
            .toHaveAttribute("aria-current", "true");
        } else {
          await expect
            .element(at.heading(`Connect ${app}`))
            .not.toBeInTheDocument();
          await expect.element(at.tab(app)).not.toHaveAttribute("aria-current");
        }
      }
    };

    await expect_only("Claude");
    window.location.hash = "#gemini";
    await expect_only("Gemini");
    await at.link("Connect ChatGPT").click();
    await expect_only("ChatGPT");
    await at.tab("Claude").click();
    await expect_only("Claude");
  });

  test("a pick after leaving and coming back jumps to its panel", async () => {
    // safari moves the page, then tells the router. chromium, which runs this,
    // does it the other way round, so this listener tells the router two frames
    // late. added before the router's own listener, to run first
    const hold = (e: PopStateEvent) => {
      if (!e.isTrusted) return;
      e.stopImmediatePropagation();
      const late = new PopStateEvent("popstate", { state: e.state });
      requestAnimationFrame(() =>
        requestAnimationFrame(() => window.dispatchEvent(late))
      );
    };
    window.addEventListener("popstate", hold);
    onTestFinished(() => window.removeEventListener("popstate", hold));
    const at = await setup();
    await at.link("Connect Gemini").click();
    await at.settled("#gemini");
    window.scrollTo(0, 0);
    await at.go("/away");
    await expect.element(at.away).toBeVisible();
    await at.go(start);

    await at.link("Connect ChatGPT").click();
    await at.settled("#chatgpt");
    await expect.element(at.heading("Connect ChatGPT")).toBeInViewport();
  });

  test("Back after a pick leaves the page", async () => {
    const at = await setup();
    await at.go("/away");
    await at.go(start);
    await at.link("Connect Gemini").click();
    await at.tab("ChatGPT").click();
    await at.settled("#chatgpt");

    window.history.back();
    await expect.element(at.away).toBeVisible();
  });

  test("Back from another page shows the app that was picked", async () => {
    const at = await setup();
    await at.tab("Gemini").click();
    await at.settled("#gemini");
    await at.go("/away");
    await expect.element(at.away).toBeVisible();

    window.history.back();
    await expect.element(at.heading("Connect Gemini")).toBeInViewport();
    await expect
      .element(at.tab("Gemini"))
      .toHaveAttribute("aria-current", "true");
  });

  test("a link to the page itself opens its top after an app was picked", async () => {
    const at = await setup();
    await at.tab("Gemini").click();
    await at.settled("#gemini");
    expect(window.scrollY).toBeGreaterThan(0);

    await at.go(start);
    await at.settled("");
    expect(window.scrollY).toBe(0);
  });
});

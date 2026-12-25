import {
  createBrowserRouter,
  RouterProvider,
  ScrollRestoration,
} from "react-router";
import { afterEach, describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { Connect } from "./connect";

let dispose = () => {};

afterEach(() => {
  dispose();
  window.history.replaceState(null, "", window.location.pathname);
  window.scrollTo(0, 0);
});

// the browser's own router and scroll restoration, as the page has: the panels
// hang on the real address, and the router reacts to the same hash changes
const setup = async () => {
  const router = createBrowserRouter([
    {
      path: "*",
      element: (
        <>
          <div className="h-[200vh]" />
          <Connect />
          <div className="h-[200vh]" />
          <ScrollRestoration />
        </>
      ),
    },
  ]);
  dispose = () => router.dispose();
  const screen = await render(<RouterProvider router={router} />);
  const tabs = screen.getByRole("navigation", { name: "Choose your app" });
  return {
    panel: (id: string) => screen.container.querySelector(`#${id}`)!,
    tab: (name: string) => tabs.getByRole("link", { name }),
    heading: (name: string) => screen.getByRole("heading", { name }),
    /** the router takes in a hash jump, then moves the page, a moment after the
     *  browser has jumped */
    settled: async (hash: string) => {
      await expect.poll(() => router.state.location.hash).toBe(hash);
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 100)));
    },
  };
};

describe("Connect", () => {
  test("carries every app's limits and steps, whichever one shows", async () => {
    const at = await setup();
    const address = "https://app.connect.better.giving/mcp";
    const first_link = (id: string) =>
      at.panel(id).querySelector("ol > li:first-child a")?.getAttribute("href");

    expect(at.panel("claude")).toMatchTextContent(address);
    expect(at.panel("claude")).toMatchTextContent(
      "Claude Free holds one custom connector."
    );
    expect(first_link("claude")).toBe("https://claude.ai/customize/connectors");

    expect(at.panel("chatgpt")).toMatchTextContent(
      "Availability depends on your ChatGPT plan and workspace."
    );
    expect(first_link("chatgpt")).toBe(
      "https://chatgpt.com/plugins/plugin_asdk_app_6ae1304e738c8191a9ba2c0d10fe2f14"
    );

    expect(at.panel("gemini")).toMatchTextContent(address);
    expect(at.panel("gemini")).toMatchTextContent(
      "Personal Google accounts only"
    );
    expect(first_link("gemini")).toBe(
      "https://gemini.google.com/customize/connectors?mcp_url=https%3A%2F%2Fapp.connect.better.giving%2Fmcp"
    );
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
    window.location.hash = "#chatgpt";
    await expect_only("ChatGPT");
    await at.tab("Claude").click();
    await expect_only("Claude");
  });

  test("a second pick from further up the page still jumps to its panel", async () => {
    const at = await setup();

    window.location.hash = "#claude";
    await at.settled("#claude");
    await expect.element(at.heading("Connect Claude")).toBeInViewport();
    window.scrollTo(0, 0);
    await expect.element(at.heading("Connect Claude")).not.toBeInViewport();

    window.location.hash = "#gemini";
    await at.settled("#gemini");
    await expect.element(at.heading("Connect Gemini")).toBeInViewport();
  });
});

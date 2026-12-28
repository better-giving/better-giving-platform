import { useEffect } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import {
  createBrowserRouter,
  MemoryRouter,
  Outlet,
  RouterProvider,
  ScrollRestoration,
  useLocation,
} from "react-router";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { cdp, page, userEvent } from "vitest/browser";
import { translate } from "#/__tests__/fixtures/translate";
import { use_route_focus } from "#/hooks/use-route-focus";
import { CONNECTOR_GUIDE } from "#/routes/agents/connector";
import Page from "./route";

const APPS = ["Claude", "ChatGPT", "Gemini"];
const start = window.location.pathname;
let dispose = () => {};

const reduce_motion = () =>
  cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });

afterEach(async () => {
  await cdp().send("Emulation.setEmulatedMedia", { features: [] });
  dispose();
  window.history.replaceState(null, "", start);
  window.scrollTo(0, 0);
});

// the browser's own router, scroll restoration and focus rule, as the site has:
// the chosen app lives in the real address, and the router reacts to the same
// hash changes
const setup = async (address = "") => {
  window.history.replaceState(null, "", address || start);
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
  // above the routes, where a navigation doesn't mount it anew
  const Root = () => {
    use_route_focus();
    return (
      <>
        <Outlet />
        <ScrollRestoration storageKey="scroll" />
        <Drawn />
      </>
    );
  };
  const router = createBrowserRouter([
    {
      Component: Root,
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
  const tabs = screen.getByRole("tablist", { name: "Your app" });
  const opening = screen.getByRole("group", {
    name: "Connect Better Giving to",
  });
  const tab = (name: string) => tabs.getByRole("tab", { name });
  const heading = (name: string) =>
    screen.getByRole("heading", { name: `Connect ${name}` });
  return {
    panel: (id: string) => screen.container.querySelector(`#${id}`)!,
    tab,
    heading,
    open: (name: string) => opening.getByRole("link", { name }),
    note: screen.getByRole("link", { name: "Note 2" }),
    back_to_claim: screen.getByRole("link", { name: "Back to the claim" }),
    copy: screen.getByRole("button", { name: "Copy address" }),
    status: screen.getByRole("status"),
    away: screen.getByText("Another page"),
    go: (to: string) => router.navigate(to),
    /** the router takes in a hash jump, then moves the page, a moment after the
     *  browser has jumped */
    settled: (hash: string) =>
      expect.poll(() => drawn_hash, { timeout: 5_000 }).toBe(hash),
    /** `null`: no app is chosen */
    expect_chosen: async (chosen: string | null) => {
      for (const app of APPS) {
        await expect
          .element(tab(app))
          .toHaveAttribute("aria-selected", String(app === chosen));
        if (app === chosen) await expect.element(heading(app)).toBeVisible();
        else await expect.element(heading(app)).not.toBeInTheDocument();
      }
    },
  };
};

describe("the steps", () => {
  test("start where the assistants' guide does", async () => {
    const at = await setup();
    const address = "https://app.connect.better.giving/mcp";
    const first_link = (id: string) =>
      at.panel(id).querySelector("ol > li:first-child a")?.getAttribute("href");

    expect(at.panel("claude")).toMatchTextContent(address);
    expect(at.panel("gemini")).toMatchTextContent(address);
    expect(first_link("gemini")).toBe(
      "https://gemini.google.com/customize/connectors?mcp_url=https%3A%2F%2Fapp.connect.better.giving%2Fmcp"
    );
    // whole addresses, without the text's own bracket, comma or full stop
    const guide_links = CONNECTOR_GUIDE.match(/https:\/\/[^\s)]*[^\s).,]/g);
    for (const id of ["claude", "chatgpt", "gemini"]) {
      expect(guide_links).toContain(first_link(id));
    }
  });

  test("Copy address copies it, says so, and is ready again after a moment", async () => {
    const write_text = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    const at = await setup(start + "#claude");

    await at.copy.click();
    expect(write_text).toHaveBeenCalledWith(
      "https://app.connect.better.giving/mcp"
    );
    await expect.element(at.status).toHaveTextContent("Copied to clipboard");
    await expect.element(at.copy).not.toBeInTheDocument();
    await expect.element(at.copy, { timeout: 5_000 }).toBeVisible();
    await expect.element(at.status).toBeEmptyDOMElement();
  });

  test("Copy address says Copied and comes back on a translated page", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const at = await setup(start + "#claude");
    await expect.element(at.copy).toBeVisible();
    translate(at.copy.element());

    await at.copy.click();
    await expect.element(at.status).toHaveTextContent("Copied to clipboard");
    await expect
      .element(page.getByRole("button", { name: "Copied", exact: true }))
      .toBeVisible();
    await expect.element(at.copy, { timeout: 5_000 }).toBeVisible();
  });

  test("Copy address selects the address where it can't copy", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error());
    const at = await setup(start + "#claude");

    await at.copy.click();
    await expect
      .poll(() => window.getSelection()?.toString())
      .toBe("https://app.connect.better.giving/mcp");
    await expect.element(at.status).toBeEmptyDOMElement();
  });

  test("a note opens from its number and leads back, with the app still in the address", async () => {
    const at = await setup(start + "#gemini");

    await at.note.click();
    const note = document.activeElement!;
    expect(note).toMatchTextContent("You must be 18 or over");
    await at.back_to_claim.last().click();
    await expect.element(at.note).toHaveFocus();
    expect(window.location.hash).toBe("#gemini");
  });

  test("show for every app without script, and only the named app's while it loads", async () => {
    const html = renderToString(
      <MemoryRouter>
        <Page />
      </MemoryRouter>
    );
    const css = [...document.querySelectorAll("style")]
      .map((s) => s.textContent)
      .join("\n");
    /** the server's page in a frame, as a browser first draws it */
    const shown = async (hash: string, scripts: boolean) => {
      const frame = document.createElement("iframe");
      frame.sandbox.add("allow-same-origin");
      if (scripts) frame.sandbox.add("allow-scripts");
      frame.srcdoc = `<style>${css}</style>${html}`;
      onTestFinished(() => frame.remove());
      await new Promise((loaded) => {
        frame.onload = loaded;
        document.body.append(frame);
      });
      const page = frame.contentWindow!;
      if (hash) {
        page.location.hash = hash;
        await expect
          .poll(() => page.document.querySelector(":target"))
          .toBeTruthy();
      }
      return [...page.document.querySelectorAll("h3")]
        .filter((h) => h.checkVisibility())
        .map((h) => h.textContent);
    };

    expect(await shown("", false)).toEqual(
      APPS.flatMap((app) => [app, "Before you connect", `Connect ${app}`])
    );
    expect(await shown("", true)).toEqual([]);
    expect(await shown("#chatgpt", true)).toEqual([
      "Before you connect",
      "Connect ChatGPT",
    ]);
  });
});

describe("choosing an app", () => {
  test("a page loaded at an app's address marks that app once the script takes over", async () => {
    const page_at = (address: string) => (
      <MemoryRouter initialEntries={[address]}>
        <Page />
      </MemoryRouter>
    );
    const container = document.createElement("div");
    // the server never sees the hash
    container.innerHTML = renderToString(page_at("/ai-assistants"));
    document.body.append(container);
    const root = hydrateRoot(container, page_at("/ai-assistants#gemini"));
    onTestFinished(() => {
      root.unmount();
      container.remove();
    });

    const screen = page.elementLocator(container);
    await expect
      .element(screen.getByRole("tab", { name: "Gemini" }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(screen.getByRole("heading", { name: "Connect Gemini" }))
      .toBeVisible();
  });

  test("starts with none, and shows the one the address names", async () => {
    const at = await setup();
    await at.expect_chosen(null);
    window.location.hash = "#gemini";
    await at.expect_chosen("Gemini");
  });

  test.each([
    ["#claude", "Claude"],
    ["#chatgpt", "ChatGPT"],
    ["#gemini", "Gemini"],
  ])("a visit to %s opens on that app", async (hash, app) => {
    const at = await setup("/away");
    await at.go(start + hash);
    await at.expect_chosen(app);
    await expect.element(at.heading(app)).toBeInViewport();
    expect(document.activeElement).toBe(at.panel(hash.slice(1)));
  });

  test("an opening button goes to the choice with its app chosen and focused", async () => {
    const at = await setup();
    await at.open("ChatGPT").click();

    await at.expect_chosen("ChatGPT");
    await expect.element(at.tab("ChatGPT")).toHaveFocus();
    await expect.element(at.tab("ChatGPT")).toBeInViewport({ ratio: 1 });
    expect(window.location.hash).toBe("#chatgpt");
  });

  test("an opening button goes there at once with motion reduced", async () => {
    await reduce_motion();
    const at = await setup();
    (at.open("ChatGPT").element() as HTMLElement).click();

    // no wait: a page that glides hasn't moved yet
    const { top, bottom } = at.tab("ChatGPT").element().getBoundingClientRect();
    expect(top).toBeGreaterThanOrEqual(0);
    expect(bottom).toBeLessThanOrEqual(window.innerHeight);
  });

  test("swaps the steps in place", async () => {
    await reduce_motion();
    const at = await setup();
    await at.open("Claude").click();
    // opening an app has scrolled to the choice: move off it, so a pick that
    // scrolls there again is caught
    window.scrollBy(0, 40);
    // one number: `toEqual` finds any two DOMRects equal
    const place = () => at.tab("Gemini").element().getBoundingClientRect().top;
    const before = place();

    await at.tab("Gemini").click();
    await at.expect_chosen("Gemini");
    expect(place()).toBe(before);
  });

  test("arrow keys move between the apps, and Enter or Space chooses", async () => {
    const at = await setup();
    await at.tab("Claude").click();

    await userEvent.keyboard("{ArrowRight}");
    await expect.element(at.tab("ChatGPT")).toHaveFocus();
    await at.expect_chosen("Claude");
    await userEvent.keyboard("{Enter}");
    await at.expect_chosen("ChatGPT");
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(at.tab("Gemini")).toHaveFocus();
    await userEvent.keyboard(" ");
    await at.expect_chosen("Gemini");
  });

  test("the tab key comes back to the chosen app", async () => {
    const at = await setup();
    await at.tab("Gemini").click();
    at.open("Gemini").element().focus();
    await userEvent.tab();
    await expect.element(at.tab("Gemini")).toHaveFocus();
  });

  test("the tab key goes from the chosen app to its steps", async () => {
    const at = await setup();
    await at.tab("Gemini").click();
    await userEvent.tab();
    expect(document.activeElement).toBe(at.panel("gemini"));
  });

  test("the tab key reaches the apps while none is chosen", async () => {
    const at = await setup();
    at.open("Gemini").element().focus();
    await userEvent.tab();
    await expect.element(at.tab("Claude")).toHaveFocus();
  });
});

describe("moving between pages", () => {
  test("Back after a pick leaves the page", async () => {
    const at = await setup();
    await at.go("/away");
    await at.go(start);
    await at.open("Gemini").click();
    await at.tab("ChatGPT").click();
    await at.expect_chosen("ChatGPT");

    window.history.back();
    await expect.element(at.away).toBeVisible();
  });

  test("Back from another page shows the app that was picked, where the page was left", async () => {
    const at = await setup("/away");
    // the key of the first entry stays the same whatever a pick writes
    await at.go(start);
    await at.tab("Gemini").click();
    await at.expect_chosen("Gemini");
    window.scrollTo(0, document.documentElement.scrollHeight);
    const left = window.scrollY;
    await expect.element(at.heading("Gemini")).not.toBeInViewport();
    await at.go("/away");
    await expect.element(at.away).toBeVisible();

    window.history.back();
    await at.expect_chosen("Gemini");
    // last to happen, and it must not scroll
    await expect.poll(() => document.activeElement?.id).toBe("gemini");
    expect(window.scrollY).toBe(left);
  });

  test("a link to the page itself opens its top after an app was picked", async () => {
    const at = await setup(start + "#gemini");
    await at.tab("Claude").click();
    expect(window.scrollY).toBeGreaterThan(0);

    await at.go(start);
    await at.expect_chosen(null);
    expect(window.scrollY).toBe(0);
  });

  test("an app typed into the address after coming back is jumped to", async () => {
    const at = await setup();
    window.location.hash = "#gemini";
    await at.settled("#gemini");
    window.scrollTo(0, 0);
    await at.go("/away");
    await expect.element(at.away).toBeVisible();
    await at.go(start);
    await at.expect_chosen(null);

    window.location.hash = "#chatgpt";
    await at.settled("#chatgpt");
    await expect.element(at.heading("ChatGPT")).toBeInViewport();
  });
});

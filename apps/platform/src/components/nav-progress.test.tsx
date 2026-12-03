import { ListCheck } from "lucide-react";
import { useState } from "react";
import { createRoutesStub, Link, Outlet } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { DashboardFrame } from "#/components/dashboard-frame/frame";
import { NavProgress, use_owns_route_progress } from "./nav-progress";

vi.mock("#/hooks/use-session", () => ({
  use_session: () => ({
    session: undefined,
    is_loading: false,
    revalidate: vi.fn(),
  }),
}));

afterEach(async () => {
  await cleanup();
  await reset_viewport();
});

const fixed_ancestor = (el: Element) => {
  for (let n = el.parentElement; n; n = n.parentElement) {
    if (getComputedStyle(n).position === "fixed") return n;
  }
  return null;
};

const slow = () => new Promise((done) => setTimeout(done, 2500));

// the root line above an outlet, as the root layout has it: a dashboard
// subtree under /admin/:id, and public pages beside it
const harness = () =>
  createRoutesStub([
    {
      path: "/",
      Component: () => (
        <>
          <NavProgress />
          <Outlet />
        </>
      ),
      children: [
        {
          path: "admin/:id",
          Component: () => (
            <DashboardFrame
              linkGroups={[
                {
                  links: [
                    {
                      title: "Banking",
                      to: "banking",
                      icon: { fn: ListCheck },
                    },
                  ],
                },
              ]}
              rootRoute="/admin/:id/"
              account={{ name: "Amara Lindqvist" }}
              rail={false}
            />
          ),
          children: [
            { path: "home", Component: () => <Link to="/pub">Leave</Link> },
            { path: "banking", loader: slow, Component: () => <h1>Bank</h1> },
          ],
        },
        { path: "pub", loader: slow, Component: () => <h1>Public page</h1> },
        {
          path: "start",
          Component: () => (
            <>
              <Link to="/pub">Go</Link>
              <Link to="/admin/1/banking">Enter</Link>
            </>
          ),
        },
      ],
    },
  ]);

describe("the route-load line", () => {
  test("a dashboard navigation draws exactly one line", async () => {
    await page.viewport(1440, 900);
    const Stub = harness();
    const screen = await render(<Stub initialEntries={["/admin/1/home"]} />);
    await screen.getByRole("link", { name: "Banking" }).first().click();
    await expect
      .element(screen.getByRole("progressbar", { name: "Loading page" }))
      .toBeVisible();
    const lines = screen.getByRole("progressbar").elements();
    expect(lines).toHaveLength(1);
    // the frame's own line, in the shell, not the root's over the window
    expect(lines[0].closest("main")).not.toBeNull();
  });

  test("a public navigation draws the root line", async () => {
    await page.viewport(1440, 900);
    const Stub = harness();
    const screen = await render(<Stub initialEntries={["/start"]} />);
    await screen.getByRole("link", { name: "Go" }).click();
    await expect
      .element(screen.getByRole("progressbar", { name: "Loading page" }))
      .toBeVisible();
    const lines = screen.getByRole("progressbar").elements();
    expect(lines).toHaveLength(1);
    // the root's line: outside any shell, in a layer fixed to the window top
    expect(lines[0].closest("main")).toBeNull();
    const layer = fixed_ancestor(lines[0]);
    expect(layer).not.toBeNull();
    const box = (layer as HTMLElement).getBoundingClientRect();
    expect([box.top, box.left, box.width]).toEqual([0, 0, 1440]);
  });

  test("entering the dashboard, the root line finishes its run", async () => {
    await page.viewport(1440, 900);
    const Stub = harness();
    const screen = await render(<Stub initialEntries={["/start"]} />);
    // every frame of the run: how many lines are drawn, and where
    const seen: { count: number; in_shell: boolean; now: string | null }[] = [];
    const observer = new MutationObserver(() => {
      const lines = document.querySelectorAll('[role="progressbar"]');
      seen.push({
        count: lines.length,
        in_shell: [...lines].some((l) => l.closest("main") != null),
        now: lines[0]?.getAttribute("aria-valuenow") ?? null,
      });
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-valuenow"],
    });
    try {
      await screen.getByRole("link", { name: "Enter" }).click();
      await expect
        .element(screen.getByRole("heading", { name: "Bank" }), {
          timeout: 6000,
        })
        .toBeVisible();
      // the frame mounted on the landing, yet the root line drew it to full
      await expect
        .element(screen.getByRole("progressbar", { name: "Loading page" }))
        .toHaveAttribute("aria-valuenow", "100");
      await vi.waitFor(
        () =>
          expect(screen.getByRole("progressbar").elements()).toHaveLength(0),
        { timeout: 3000 }
      );
    } finally {
      observer.disconnect();
    }
    expect(Math.max(...seen.map((s) => s.count))).toBe(1);
    expect(seen.some((s) => s.in_shell)).toBe(false);
    expect(seen.some((s) => s.now === "100")).toBe(true);
  });

  test("leaving the dashboard, the line goes with the frame", async () => {
    await page.viewport(1440, 900);
    const Stub = harness();
    const screen = await render(<Stub initialEntries={["/admin/1/home"]} />);
    await screen.getByRole("link", { name: "Leave" }).click();
    await expect
      .element(screen.getByRole("heading", { name: "Public page" }), {
        timeout: 6000,
      })
      .toBeVisible();
    // the run began in the frame, so it stays the frame's: the root draws no
    // full-width line in its place on the landing
    expect(screen.getByRole("link", { name: "Banking" }).query()).toBeNull();
    expect(screen.getByRole("progressbar").elements()).toHaveLength(0);
  });
});

// two layouts holding the claim at once: the root line stands down until
// both are gone
function Claim() {
  use_owns_route_progress();
  return null;
}

describe("route-load line claims", () => {
  const two_claimants = () =>
    createRoutesStub([
      {
        path: "/",
        Component: () => {
          const [a, set_a] = useState(true);
          const [b, set_b] = useState(true);
          return (
            <>
              <NavProgress />
              {a && <Claim />}
              {b && <Claim />}
              <button type="button" onClick={() => set_a(false)}>
                Drop A
              </button>
              <button type="button" onClick={() => set_b(false)}>
                Drop B
              </button>
              <Link to="/one">Go one</Link>
              <Link to="/two">Go two</Link>
              <Outlet />
            </>
          );
        },
        children: [
          { path: "start", Component: () => <p>Start</p> },
          { path: "one", loader: slow, Component: () => <h1>One</h1> },
          { path: "two", loader: slow, Component: () => <h1>Two</h1> },
        ],
      },
    ]);

  test("the root line stays down until the last of two claimants unmounts", async () => {
    await page.viewport(1440, 900);
    const Stub = two_claimants();
    const screen = await render(<Stub initialEntries={["/start"]} />);
    await screen.getByRole("button", { name: "Drop A" }).click();
    // one claimant left: a run begun now is not the root's
    let most = 0;
    const observer = new MutationObserver(() => {
      most = Math.max(
        most,
        document.querySelectorAll('[role="progressbar"]').length
      );
    });
    observer.observe(document.body, { subtree: true, childList: true });
    try {
      await screen.getByRole("link", { name: "Go one" }).click();
      await expect
        .element(screen.getByRole("heading", { name: "One" }), {
          timeout: 6000,
        })
        .toBeVisible();
    } finally {
      observer.disconnect();
    }
    expect(most).toBe(0);
    // the read is live: with the last claim gone the root draws the next run
    await screen.getByRole("button", { name: "Drop B" }).click();
    await screen.getByRole("link", { name: "Go two" }).click();
    await expect
      .element(screen.getByRole("progressbar", { name: "Loading page" }))
      .toBeVisible();
  });
});

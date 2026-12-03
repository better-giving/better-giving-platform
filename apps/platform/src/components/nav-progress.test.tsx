import { ListCheck } from "lucide-react";
import { createRoutesStub, Link, Outlet } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { DashboardFrame } from "#/components/dashboard-frame/frame";
import { NavProgress } from "./nav-progress";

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
    expect(screen.getByRole("progressbar").elements()).toHaveLength(1);
  });

  test("a public navigation draws the root line", async () => {
    await page.viewport(1440, 900);
    const Stub = harness();
    const screen = await render(<Stub initialEntries={["/start"]} />);
    await screen.getByRole("link", { name: "Go" }).click();
    await expect
      .element(screen.getByRole("progressbar", { name: "Loading page" }))
      .toBeVisible();
    expect(screen.getByRole("progressbar").elements()).toHaveLength(1);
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

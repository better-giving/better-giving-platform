import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { reset_viewport } from "#/__tests__/fixtures/viewport";

// the route module's middleware and loader don't run under a stub render
vi.mock("#/.server/auth", () => ({
  account_of: vi.fn(),
  auth_mdlwr: vi.fn(),
  user_ctx: {},
}));

vi.mock("#/hooks/use-session", () => ({
  use_session: () => ({
    session: { signed_in: true, avatar_url: undefined },
    is_loading: false,
    revalidate: vi.fn(),
  }),
}));

import DonorDashboard from "./route";

afterEach(async () => {
  await cleanup();
  await reset_viewport();
});

describe("donor dashboard shell", () => {
  test("the sidebar carries the signed-in account control", async () => {
    // the account sits in the sidebar from md; a phone holds it in the drawer
    await page.viewport(1440, 900);
    const Stub = createRoutesStub([
      {
        path: "/dashboard",
        // the loader's `user`, which the route's own loader supplies live
        loader: () => ({
          account: { name: "Amara Lindqvist", email: "amara@example.org" },
          rail: false,
        }),
        Component: DonorDashboard,
        children: [{ index: true, Component: () => <h1>Jane Doe</h1> }],
      },
    ]);
    const screen = await render(<Stub initialEntries={["/dashboard"]} />);

    await expect
      .element(
        screen
          .getByRole("complementary")
          .getByRole("button", { name: /Amara Lindqvist/ })
      )
      .toBeVisible();
  });
});

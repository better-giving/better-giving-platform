import { createRoutesStub, useParams } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { reset_viewport } from "#/__tests__/fixtures/viewport";

vi.mock("$/pg/queries/npo", () => ({ npo_get: vi.fn() }));
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({
    user_ctx: true,
    middleware: true,
  })
);
vi.mock("#/hooks/use-session", () => ({
  use_session: () => ({
    session: undefined,
    is_loading: false,
    revalidate: vi.fn(),
  }),
}));
const two_orgs = [
  { id: 11, name: "Current Org", logo: undefined },
  { id: 22, name: "Second Org", logo: undefined },
];
const user_orgs = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("#/hooks/use-user", () => ({
  use_user: () => ({ user: { orgs: user_orgs.list } }),
}));

import AdminLayout from "./route";

afterEach(async () => {
  await cleanup();
  await reset_viewport();
});

function OrgView() {
  const { id } = useParams();
  return <h1>{`viewing org ${id}`}</h1>;
}

const endow = {
  name: "Current Org",
  logo: null,
  allocation: undefined,
  payout_minimum: undefined,
};

const Stub = createRoutesStub([
  {
    path: "/admin/:id",
    Component: AdminLayout as any,
    loader: ({ params }) => ({
      account: { name: "Amara Lindqvist", email: "amara@example.org" },
      id: Number(params.id),
      rail: false,
      endow,
    }),
    children: [{ index: true, Component: OrgView }],
  },
]);

describe("npo admin org switcher", () => {
  test("heads the sidebar in the app mark's place, lists the orgs, and switching navigates", async () => {
    user_orgs.list = two_orgs;
    await page.viewport(1440, 900);
    const screen = await render(<Stub initialEntries={["/admin/11"]} />);

    const banner = screen.getByRole("banner");
    const sidebar = screen.getByRole("complementary");
    const trigger = sidebar.getByRole("button", {
      name: "Current Org",
      exact: true,
    });
    await expect.element(trigger).toBeVisible();

    // once, in the sidebar head: the bar holds no switcher and the app mark
    // is not drawn beside it
    expect(
      banner.getByRole("button", { name: "Current Org", exact: true }).query()
    ).toBeNull();
    expect(screen.getByTitle("Go to Home page").query()).toBeNull();

    await trigger.click();
    const second = screen.getByRole("menuitem", { name: "Second Org" });
    await expect.element(second).toBeVisible();
    // registering is a long process, not a menu shortcut
    expect(
      screen.getByRole("menuitem", { name: "Register another org" }).query()
    ).toBeNull();
    await second.click();

    await expect
      .element(screen.getByRole("heading", { name: "viewing org 22" }))
      .toBeVisible();
  });

  test("keyboard: Enter opens, an arrow moves, a press on another org navigates to it", async () => {
    user_orgs.list = two_orgs;
    await page.viewport(1440, 900);
    const screen = await render(<Stub initialEntries={["/admin/11"]} />);

    const trigger = screen
      .getByRole("complementary")
      .getByRole("button", { name: "Current Org", exact: true });
    await expect.element(trigger).toBeVisible();
    (trigger.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("menuitem", { name: "Current Org" }))
      .toHaveAttribute("data-highlighted");

    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(screen.getByRole("menuitem", { name: "Second Org" }))
      .toHaveAttribute("data-highlighted");
    // registry gap: `Menu` has no `navigate` hook, so Enter on a link row is
    // zag's default full-page load, which would reload this test's iframe. the
    // keyboard reached the row; the pointer press takes the client-side route
    await screen.getByRole("menuitem", { name: "Second Org" }).click();

    await expect
      .element(screen.getByRole("heading", { name: "viewing org 22" }))
      .toBeVisible();
  });

  test("on a phone the switcher heads the drawer, and switching org closes it", async () => {
    user_orgs.list = two_orgs;
    await page.viewport(390, 844);
    const screen = await render(<Stub initialEntries={["/admin/11"]} />);

    const menu_button = screen.getByRole("button", { name: "Menu" });
    await menu_button.click();
    const drawer = screen.getByRole("dialog", { name: "Menu" });
    const trigger = drawer.getByRole("button", {
      name: "Current Org",
      exact: true,
    });
    await expect.element(trigger).toBeVisible();
    await trigger.click();
    await screen.getByRole("menuitem", { name: "Second Org" }).click();

    await expect
      .element(screen.getByRole("heading", { name: "viewing org 22" }))
      .toBeVisible();
    await expect.element(menu_button).toHaveAttribute("aria-expanded", "false");
  });

  test("with one org the sidebar head shows it with no switcher", async () => {
    user_orgs.list = [two_orgs[0]];
    await page.viewport(1440, 900);
    const screen = await render(<Stub initialEntries={["/admin/11"]} />);

    const sidebar = screen.getByRole("complementary");
    await expect
      .element(sidebar.getByText("Current Org").first())
      .toBeVisible();
    expect(
      sidebar.getByRole("button", { name: "Current Org", exact: true }).query()
    ).toBeNull();
  });
});

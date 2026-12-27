import { createRoutesStub } from "react-router";
import { describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import type { AuthUser } from "#/types/auth";
import type { LoaderData } from "./api";

vi.mock("./api", () => ({ members: vi.fn(), delete_action: vi.fn() }));
vi.mock("remix-client-cache", () => ({
  CacheRoute: (Component: any) => Component,
  createClientLoaderCache: () => undefined,
}));

import Page from "./route";

const SITE_NOTE =
  /The people below get its donation and banking emails\. The site can have more members\./;

const render_page = (site_host: string | null) => {
  const data: LoaderData = {
    user: { id: "staff", email: "staff@example.com" } as AuthUser,
    admins: [
      {
        id: "ada",
        email: "ada@example.com",
        first_name: "Ada",
        last_name: "L",
        pending: false,
      },
    ],
    site_host,
  };
  const Stub = createRoutesStub([
    {
      path: "/admin/:id/members",
      Component: Page as any,
      loader: () => data,
      HydrateFallback: () => null,
    },
  ]);
  return render(<Stub initialEntries={["/admin/1/members"]} />);
};

describe("members page", () => {
  test("sends staff to the nonprofit's own site, says the list is partial, and offers no invite", async () => {
    const screen = await render_page("hope.better.giving");

    await expect
      .element(screen.getByRole("link", { name: "hope.better.giving" }))
      .toHaveAttribute("href", "https://hope.better.giving");
    await expect.element(screen.getByText(SITE_NOTE)).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Invite user" }).query()
    ).toBeNull();
  });

  test("offers an invite, and no site note, when the nonprofit has no open site", async () => {
    const screen = await render_page(null);

    await expect
      .element(screen.getByRole("link", { name: "Invite user" }))
      .toHaveAttribute("href", "/admin/1/members/add");
    expect(screen.getByText(SITE_NOTE).query()).toBeNull();
  });
});

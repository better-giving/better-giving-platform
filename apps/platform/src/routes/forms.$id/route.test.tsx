import { createRoutesStub } from "react-router";
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import type { Route } from "./+types/route";
import Page from "./route";

async function reach_checkout(recipient_npo_id: number, npo_name: string) {
  const Stub = createRoutesStub([
    {
      path: "/forms/:id",
      Component: Page,
      HydrateFallback: () => null,
      loader: (): Route.ComponentProps["loaderData"] => ({
        id: "spring",
        name: "Spring drive",
        status: "active",
        base_url: "https://example.org",
        recipient_npo_id,
        recipient_fund_id: null,
        recipient_details: {
          name: npo_name,
          hide_bg_tip: true,
          donor_address_required: false,
        },
        donate_methods: ["ira_qcd"],
        accent_primary: null,
        accent_secondary: null,
        defaults: null,
        freq_opts: null,
        increments: null,
        program_id: null,
        program_name: null,
        success_redirect: null,
      }),
    },
  ]);
  const screen = await render(<Stub initialEntries={["/forms/spring"]} />);

  await screen.getByLabelText(/donation amount/i).fill("100");
  await screen.getByRole("button", { name: "Continue" }).click();
  return screen;
}

test("the embedded form names the nonprofit by its current name at checkout", async () => {
  const screen = await reach_checkout(20, "Harbor Nonprofit");
  await expect
    .element(screen.getByText(/grants unrestricted funds to Harbor Nonprofit/))
    .toBeVisible();
});

test("the embedded form for gifts to Better Giving keeps the form's name at checkout", async () => {
  const screen = await reach_checkout(1, "Better Giving");
  await expect
    .element(screen.getByText(/grants unrestricted funds to Spring drive/))
    .toBeVisible();
});

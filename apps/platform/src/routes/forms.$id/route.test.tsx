import { createRoutesStub } from "react-router";
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import type { Route } from "./+types/route";
import Page from "./route";

test("the embedded form recommends the nonprofit by its current name at checkout", async () => {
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
        recipient_npo_id: 20,
        recipient_fund_id: null,
        recipient_details: {
          name: "Harbor Nonprofit",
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
  await expect
    .element(screen.getByText(/as a recommendation for Harbor Nonprofit/))
    .toBeVisible();
});

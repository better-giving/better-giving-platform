import { createRoutesStub, Outlet } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { layer_ready } from "#/__tests__/fixtures/layer-ready";
import MarketplaceFilter from "#/routes/_app.marketplace.filter/filter";
import { Filter as Applications } from "#/routes/platform.applications/filter";
import { Filter as BankingApplications } from "#/routes/platform.banking-applications/filter";

/** a list open inside a filter popup: the first Escape is the list's */
describe("Escape with a list open in a filter", () => {
  test.each([
    ["applications", Applications, "Country"],
    ["applications", Applications, "Application Status"],
    ["banking applications", BankingApplications, "Application Status"],
  ])("%s: %#", async (_, Filter, field) => {
    const Stub = createRoutesStub([
      { path: "/", Component: () => <Filter isDisabled={false} /> },
    ]);
    const screen = await render(<Stub />);
    const trigger = screen.getByRole("button", { name: "Filter" });
    await trigger.click();
    const popup = screen.getByRole("dialog", { name: "Filter" });
    await popup.getByRole("combobox", { name: field }).click();
    await expect.element(screen.getByRole("listbox")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("listbox")).not.toBeInTheDocument();
    await expect.element(popup).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(popup).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();
  });

  test("marketplace", async () => {
    const Stub = createRoutesStub([
      {
        path: "/marketplace",
        Component: () => (
          <>
            <p>the list</p>
            <Outlet />
          </>
        ),
        children: [{ path: "filter", Component: MarketplaceFilter }],
      },
    ]);
    const screen = await render(
      <Stub initialEntries={["/marketplace/filter?query=food"]} />
    );
    await layer_ready();
    const dialog = screen.getByRole("dialog", { name: "Filters" });
    await dialog.getByRole("combobox", { name: "Countries" }).click();
    await expect.element(screen.getByRole("listbox")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("listbox")).not.toBeInTheDocument();
    await expect.element(dialog).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
  });
});

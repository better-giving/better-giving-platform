import { MemoryRouter, useLocation } from "react-router";
import { describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Button } from "./button";
import { Menu, MenuItem } from "./menu";

function Loc() {
  return <p data-testid="loc">{useLocation().pathname}</p>;
}

function Subject() {
  return (
    <MemoryRouter initialEntries={["/start"]}>
      <Loc />
      <Menu trigger={<Button variant="secondary">Actions</Button>}>
        <MenuItem value="open" to="/target">
          Open page
        </MenuItem>
      </Menu>
    </MemoryRouter>
  );
}

describe("Menu", () => {
  test("Enter on a `to` row navigates through the router", async () => {
    const screen = await render(<Subject />);
    await screen.getByRole("button", { name: "Actions" }).click();
    await expect
      .element(screen.getByRole("menuitem", { name: "Open page" }))
      .toBeVisible();

    await userEvent.keyboard("{ArrowDown}{Enter}");

    await expect
      .element(screen.getByTestId("loc"))
      .toHaveTextContent("/target");
  });
});

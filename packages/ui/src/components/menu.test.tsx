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
  test("Enter on a `to` row is a router navigation, not a page load", async () => {
    const clicks: MouseEvent[] = [];
    const record = (e: MouseEvent) => clicks.push(e);
    // capture phase: it sees the row's click even when it does not bubble
    document.addEventListener("click", record, true);
    try {
      const screen = await render(<Subject />);
      await screen.getByRole("button", { name: "Actions" }).click();
      await expect
        .element(screen.getByRole("menuitem", { name: "Open page" }))
        .toBeVisible();
      clicks.length = 0;

      await userEvent.keyboard("{ArrowDown}{Enter}");

      await expect
        .element(screen.getByTestId("loc"))
        .toHaveTextContent("/target");
      const row_clicks = clicks.filter(
        (e) => e.target instanceof HTMLAnchorElement
      );
      expect(row_clicks).toHaveLength(1);
      // react-router's Link prevents the anchor's own navigation; a click
      // React never saw would leave it to the browser, and the page unloads
      expect(row_clicks[0]?.bubbles).toBe(true);
      expect(row_clicks[0]?.defaultPrevented).toBe(true);
    } finally {
      document.removeEventListener("click", record, true);
    }
  });
});

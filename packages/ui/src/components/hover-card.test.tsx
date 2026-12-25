import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { Content, HoverCard } from "./hover-card";
import { popup_shell } from "./popup";

describe("HoverCard", () => {
  test("Content carries the shell, and the caller's classes ride after it", async () => {
    const screen = await render(
      <HoverCard tip={<Content className="w-80">a card</Content>}>
        <button type="button">trigger</button>
      </HoverCard>
    );
    await screen.getByRole("button", { name: "trigger" }).hover();
    const body = screen.getByText("a card");
    await expect.element(body).toBeVisible();
    const cls = body.element().className.split(/\s+/);
    for (const c of popup_shell.split(" ")) expect(cls).toContain(c);
    expect(cls).toContain("w-80");
  });

  test("keyboard focus on the trigger opens the card, and Escape closes it", async () => {
    await render(
      <HoverCard tip={<Content>a card</Content>}>
        <button type="button">trigger</button>
      </HoverCard>
    );
    await userEvent.keyboard("{Tab}");
    await expect.element(page.getByText("a card")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("a card")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button")).toHaveFocus();
  });
});

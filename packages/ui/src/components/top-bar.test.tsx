import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { TopBar } from "./top-bar";

type Bar = ComponentProps<typeof TopBar>;

const mount = (bar: Bar) =>
  render(
    <MemoryRouter>
      <TopBar {...bar} />
    </MemoryRouter>
  );

// vitest's browser default: a width set here would otherwise reach the next file
afterEach(async () => {
  await cleanup();
  await page.viewport(414, 896);
});

const header = () => document.querySelector("header");
const desktop = () => page.viewport(1440, 900);

describe("TopBar account slot", () => {
  test("a pending account holds the avatar's room empty, so the bar keeps its row", async () => {
    await desktop();
    const screen = await mount({
      brand: <span>Acme</span>,
      account: "pending",
    });
    expect(screen.getByRole("button").elements()).toHaveLength(0);
    const room = header()?.querySelector("span[aria-hidden='true']");
    expect(room?.getBoundingClientRect().width).toBe(32);
  });

  test("a pending account alone does not keep the bar's row away: it draws", async () => {
    await desktop();
    await mount({ account: "pending" });
    expect(getComputedStyle(header() as HTMLElement).display).not.toBe("none");
  });

  test("signed_out draws in the account's slot, and an account replaces it", async () => {
    await desktop();
    const out = await mount({
      signed_out: <a href="/login">Log in</a>,
    });
    await expect
      .element(out.getByRole("link", { name: "Log in" }))
      .toBeVisible();
    await cleanup();

    const signed_in = await mount({
      signed_out: <a href="/login">Log in</a>,
      account: { name: "Amara Lindqvist", menu: null },
    });
    await expect
      .element(signed_in.getByRole("button", { name: "Amara Lindqvist" }))
      .toBeVisible();
    expect(
      signed_in.getByRole("link", { name: "Log in" }).elements()
    ).toHaveLength(0);
  });
});

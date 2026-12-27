import { createRoutesStub } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import type { ConfirmPage } from "$/banking/confirm-request";

const read = vi.hoisted(() => vi.fn());
const confirm = vi.hoisted(() => vi.fn());
vi.mock("$/banking/confirm-request", () => ({
  read_confirm_page: read,
  confirm_bank_request: confirm,
}));
vi.mock("$/pg/db", () => ({ db: {} }));

import BankConfirm, { action, loader } from "./bank-confirm";

const shown = { npo_name: "Bright Path Trust", account: "EUR account" };

beforeEach(() => {
  read.mockReset();
  confirm.mockReset();
});

test.each([
  ["Request confirmed", { state: "confirmed", ...shown }, 200],
  [
    "This account can't be added",
    { state: "refused", ...shown, message: "Max 10" },
    409,
  ],
] as [string, ConfirmPage, number][])(
  "pressing Confirm moves focus to the answer's heading, %s; opening the link moves none",
  async (heading, answer, status) => {
    read.mockResolvedValue({ page: { state: "ready", ...shown }, status: 200 });
    confirm.mockImplementation(async () => {
      if (answer.state === "confirmed")
        read.mockResolvedValue({ page: answer, status: 200 });
      return { page: answer, status };
    });
    const Stub = createRoutesStub([
      {
        path: "/bank-confirm",
        Component: BankConfirm as any,
        HydrateFallback: () => null,
        loader: loader as any,
        action: action as any,
      },
    ]);
    const screen = await render(
      <Stub initialEntries={["/bank-confirm?token=t"]} />
    );
    const button = screen.getByRole("button", { name: "Confirm" });
    await expect.element(button).toBeVisible();
    expect(document.activeElement).toBe(document.body);

    await button.click();

    await expect
      .element(screen.getByRole("heading", { name: heading }))
      .toHaveFocus();
  }
);

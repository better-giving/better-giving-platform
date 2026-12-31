import { afterEach, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import type { IWireDetails } from "./api";
import { WireDetails } from "./wire-details";

const wire: IWireDetails = {
  staff: true,
  account_holder: "River Foundation",
  account_number: "0001-2345 0678",
  swift_bic: "TESTUS12",
  routing_number: "001234567",
  bank_name: "River Bank",
  bank_address: null,
  holder_address: null,
  intermediary_bank: null,
  currency: "USD",
  note: "Use the signed statement.",
};

afterEach(() => {
  vi.restoreAllMocks();
});

test("staff see and can copy the exact account number and either bank code", async () => {
  const write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockResolvedValue(undefined);
  const screen = await render(<WireDetails wire={wire} />);
  await expect.element(screen.getByText("0001-2345 0678")).toBeVisible();
  await expect
    .element(screen.getByText("Use the signed statement."))
    .toBeVisible();
  expect(
    screen.getByRole("button", { name: "Copy Staff note" }).query()
  ).toBeNull();
  expect(screen.getByText("Bank address").query()).toBeNull();

  const account = screen.getByRole("button", {
    name: "Copy Account number or IBAN",
  });
  await account.click();
  expect(write).toHaveBeenLastCalledWith("0001-2345 0678");
  await expect.element(account).toHaveFocus();
  await expect
    .element(screen.getByText("Copied to clipboard"))
    .toBeInTheDocument();
  await screen.getByRole("button", { name: "Copy SWIFT / BIC" }).click();
  expect(write).toHaveBeenLastCalledWith("TESTUS12");
  await screen.getByRole("button", { name: "Copy Routing number" }).click();
  expect(write).toHaveBeenLastCalledWith("001234567");
});

test("members see the account description from the server without a note or controls", async () => {
  const screen = await render(
    <WireDetails
      wire={{ ...wire, staff: false, account_number: "Ending in 0678" }}
    />
  );
  await expect.element(screen.getByText("Ending in 0678")).toBeVisible();
  expect(screen.getByText("Use the signed statement.").query()).toBeNull();
  expect(screen.getByRole("button").query()).toBeNull();
});

test("the copied confirmation clears after a moment", async () => {
  vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const screen = await render(<WireDetails wire={wire} />);
  const account = screen.getByRole("button", {
    name: "Copy Account number or IBAN",
  });
  await account.click();
  await expect
    .element(screen.getByText("Copied to clipboard"))
    .toBeInTheDocument();
  await expect
    .element(screen.getByText("Copied to clipboard"), { timeout: 3000 })
    .not.toBeInTheDocument();
});

test("a denied copy keeps the value available and allows a retry", async () => {
  vi.spyOn(navigator.clipboard, "writeText")
    .mockRejectedValueOnce(new Error("clipboard denied"))
    .mockResolvedValue(undefined);
  const screen = await render(<WireDetails wire={wire} />);
  const account = screen.getByRole("button", {
    name: "Copy Account number or IBAN",
  });
  await account.click();
  await expect.element(screen.getByText(/copy failed/i)).toBeVisible();
  expect(screen.getByText("Copied to clipboard").query()).toBeNull();
  await expect.element(screen.getByText("0001-2345 0678")).toBeVisible();
  await account.click();
  await expect
    .element(screen.getByText("Copied to clipboard"))
    .toBeInTheDocument();
  expect(screen.getByText(/copy failed/i).query()).toBeNull();
});

import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { Money } from "./money";

describe("Money", () => {
  test("prints a fiat figure at its minor units", async () => {
    const screen = await render(
      <Money amount={25.99} amount_usd={18.97} currency="CAD" />
    );
    await expect.element(screen.getByText("25.99")).toBeVisible();
  });

  test("rounds a fiat figure up, not down to cents like a plain number", async () => {
    const screen = await render(
      <Money amount={500.501} amount_usd={25.03} currency="MXN" />
    );
    await expect.element(screen.getByText("500.51")).toBeVisible();
  });

  test("keeps a crypto token's decimals", async () => {
    const screen = await render(
      <Money
        amount={(9.88 * 0.00023238) / 11.48}
        amount_usd={9.879999999999999}
        currency="BTC"
      />
    );
    await expect
      .element(screen.getByText("0.00019999", { exact: true }))
      .toBeVisible();
    await expect.element(screen.getByText("$9.88")).toBeVisible();
  });

  test("a staff row keeps the coin amount without a dollar equivalent", async () => {
    const screen = await render(<Money amount={0.00015} currency="BTC" />);
    await expect
      .element(screen.getByText("0.00015", { exact: true }))
      .toBeVisible();
  });

  test("fiat without a USD value falls back to a plain two-decimal number", async () => {
    const screen = await render(<Money amount={500.501} currency="MXN" />);
    await expect
      .element(screen.getByText("500.50", { exact: true }))
      .toBeVisible();
  });

  test("rounds the usd equivalent of foreign-currency and crypto gifts to the nearest cent", async () => {
    const jpy = await render(
      <Money amount={5000} amount_usd={30.886} currency="JPY" />
    );
    await expect.element(jpy.getByText("5000", { exact: true })).toBeVisible();
    await expect.element(jpy.getByText("$30.89")).toBeVisible();

    const btc = await render(
      <Money amount={0.00015} amount_usd={14.836} currency="BTC" />
    );
    await expect.element(btc.getByText("$14.84")).toBeVisible();
  });
});

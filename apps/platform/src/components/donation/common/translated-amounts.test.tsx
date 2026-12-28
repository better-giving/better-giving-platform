import { expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { translate } from "#/__tests__/fixtures/translate";
import { TokenField } from "../../token-field";
import { Incrementers } from "./incrementers";

test("quick amounts follow the currency on a translated page", async () => {
  const props = {
    on_increment: vi.fn(),
    increments: [{ value: "40", label: "" }],
    precision: 0,
  };
  const screen = await render(<Incrementers {...props} rate={1} code="usd" />);
  const button = screen.getByRole("button");
  await expect.element(button).toHaveTextContent("+40 USD");
  translate(screen.container);

  await screen.rerender(<Incrementers {...props} rate={0.9} code="eur" />);
  await expect.element(button).toHaveTextContent("+36 EUR");
});

test("the dollar value follows the amount on a translated page", async () => {
  const props = { label: "Amount", on_change: vi.fn() };
  const screen = await render(
    <TokenField {...props} amount="1" amount_usd={2500} />
  );
  await expect.element(screen.getByText("~$2,500")).toBeInTheDocument();
  translate(screen.container);

  await screen.rerender(<TokenField {...props} amount="2" amount_usd={5000} />);
  await expect.element(screen.getByText("~$5,000")).toBeInTheDocument();
});

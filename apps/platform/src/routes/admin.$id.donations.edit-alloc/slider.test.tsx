import { useState } from "react";
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import type { IAllocation } from "@/donations";
import { AllocationSlider } from "./slider";

function Editor({ disabled }: { disabled?: boolean }) {
  const [alloc, set_alloc] = useState<IAllocation>({
    cash: 50,
    liq: 30,
    lock: 20,
  });
  return (
    <>
      <AllocationSlider
        value={alloc}
        onChange={set_alloc}
        disabled={disabled}
      />
      <output>{`${alloc.cash}/${alloc.liq}/${alloc.lock}`}</output>
    </>
  );
}

test("each handle moves its own split, and the three always add up to 100", async () => {
  const screen = await render(<Editor />);
  const total = screen.getByRole("status");
  const grant = screen.getByRole("slider", { name: /Grant and Savings/ });
  const invest = screen.getByRole("slider", { name: /Savings and Investment/ });

  (grant.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(total).toHaveTextContent("51/29/20");

  (invest.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
  await expect.element(total).toHaveTextContent("51/27/22");

  // the handles meet and stop: savings never goes under zero
  await userEvent.keyboard("{Home}");
  await expect.element(total).toHaveTextContent("51/0/49");
});

test("a disabled slider holds its split", async () => {
  const screen = await render(<Editor disabled />);
  for (const handle of screen.getByRole("slider").elements())
    expect(handle).toBeDisabled();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("50/30/20");
});

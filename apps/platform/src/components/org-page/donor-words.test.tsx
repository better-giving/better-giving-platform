import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { message } from "#/__tests__/fixtures/org-layout";
import { DonorWords } from "./donor-words";
import type { IDonorMessage } from "./items";

afterEach(cleanup);

interface IPaged {
  pages: IDonorMessage[][];
}

/** the first page, then each next one on `on_more`, which goes once the
 * last page is in */
function Paged({ pages }: IPaged) {
  const [shown, set_shown] = useState(1);
  const messages = pages.slice(0, shown).flat();
  return (
    <DonorWords
      messages={messages}
      columns={3}
      on_more={shown < pages.length ? () => set_shown(shown + 1) : undefined}
    />
  );
}

describe("DonorWords", () => {
  test("each message over its donor's name, and never an amount", async () => {
    const screen = await render(
      <DonorWords messages={[message(1), message(2)]} columns={1} />
    );
    const region = screen.getByRole("region", { name: "Words from donors" });
    await expect.element(region).toBeVisible();
    const figures = region.element().querySelectorAll("figure");
    expect(figures).toHaveLength(2);
    expect(figures[0].querySelector("blockquote")?.textContent).toBe(
      "“Keep up the good work, from donor 1.”"
    );
    expect(figures[0].querySelector("figcaption")).toHaveTextContent("Donor 1");
    // nothing but the quote and the name is drawn: any extra field would show here
    expect(figures[1].textContent).toBe(
      "“Keep up the good work, from donor 2.”Donor 2"
    );
    // the last page is in: nothing more to ask for
    expect(region.getByRole("button").query()).toBeNull();
  });

  test("no messages, nothing at all", async () => {
    const screen = await render(<DonorWords messages={[]} columns={3} />);
    expect(screen.container.querySelector("section")).toBeNull();
  });

  test('"More words from donors" brings the next page and moves focus to its first message', async () => {
    const screen = await render(
      <Paged pages={[[message(1), message(2)], [message(3)]]} />
    );
    await screen
      .getByRole("button", { name: "More words from donors" })
      .click();
    const third = screen
      .getByText("Keep up the good work, from donor 3.")
      .element()
      .closest("li") as HTMLElement;
    await expect.poll(() => document.activeElement).toBe(third);
    expect(
      screen.getByRole("button", { name: "More words from donors" }).query()
    ).toBeNull();
  });

  test("a press while a page is on its way asks again, so a failed page can be retried", async () => {
    const on_more = vi.fn();
    const screen = await render(
      <DonorWords messages={[message(1)]} columns={1} on_more={on_more} />
    );
    const more = screen.getByRole("button", { name: "More words from donors" });
    await more.click();
    await more.click();
    expect(on_more).toHaveBeenCalledTimes(2);
  });
});

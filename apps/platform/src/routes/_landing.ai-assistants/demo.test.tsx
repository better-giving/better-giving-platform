import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { Demo } from "./demo";

const setup = async () => {
  const screen = await render(<Demo />);
  return {
    publish: screen.getByRole("button", { name: "Publish" }),
    how: screen.getByRole("button", { name: "How is it doing?" }),
    connect: screen.getByRole("link", { name: "Connect yours" }),
    restart: screen.getByRole("button", { name: "Start over" }),
    news: screen.getByRole("status"),
  };
};

describe("Demo", () => {
  test("rests on the draft, with none of the later controls", async () => {
    const at = await setup();

    await expect.element(at.publish).toBeVisible();
    await expect.element(at.how).not.toBeInTheDocument();
    await expect.element(at.connect).not.toBeInTheDocument();
    await expect.element(at.restart).not.toBeInTheDocument();
    await expect.element(at.news).toBeEmptyDOMElement();
    // only a press moves focus, never the page loading
    expect(document.activeElement).toBe(document.body);
  });

  test("plays through and starts over, moving focus and saying what changed", async () => {
    const at = await setup();

    await at.publish.click();
    await expect.element(at.how).toHaveFocus();
    await expect.element(at.publish).not.toBeInTheDocument();
    await expect.element(at.connect).not.toBeInTheDocument();
    await expect
      .element(at.news)
      .toHaveTextContent("Published. Donors can open it now.");

    await at.how.click();
    await expect.element(at.connect).toHaveFocus();
    await expect.element(at.restart).toBeVisible();
    await expect.element(at.how).not.toBeInTheDocument();
    await expect
      .element(at.news)
      .toHaveTextContent("$9,840 raised of $12,000, 82% of goal.");

    await at.restart.click();
    await expect.element(at.publish).toHaveFocus();
    await expect.element(at.restart).not.toBeInTheDocument();
    await expect.element(at.news).toBeEmptyDOMElement();
  });
});

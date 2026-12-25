import { createRoutesStub } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import TermsDonors from "./route";

const Stub = createRoutesStub([
  { path: "/terms-of-use", Component: TermsDonors },
]);

const item = async (title: string) => {
  const screen = await render(<Stub initialEntries={["/terms-of-use"]} />);
  return {
    screen,
    text:
      screen.getByText(title, { exact: true }).element().closest("li")
        ?.textContent ?? "",
  };
};

describe("donor terms", () => {
  test("Control of Funds offers a corrected receipt for a reversed gift, partial refunds included", async () => {
    const { text } = await item("Control of Funds");

    expect(text).toContain(
      "Better Giving may, in its sole discretion, refund all or part of a donation"
    );
    expect(text).toContain(
      "that receipt does not cover the amount returned to you, and Better Giving will, on request, issue you a corrected receipt showing the amount Better Giving kept, if any (for a partial refund, the original amount less the amount returned to you)"
    );
    expect(text).not.toContain("void");
  });

  test("the refund item that Disputed Payments cites as Section 1(a) is Control of Funds", async () => {
    const { screen, text } = await item("Disputed Payments");
    const first = screen.container.querySelector(
      "main > ol > li > ol > li:first-child"
    );

    expect(text).toContain("refunded under Section 1(a)");
    expect(first?.textContent?.startsWith("Control of Funds")).toBe(true);
    expect(first?.textContent).toContain("corrected receipt");
  });

  test("a revision takes effect seven days after posting, not immediately, and the earlier version stays linked", async () => {
    const screen = await render(<Stub initialEntries={["/terms-of-use"]} />);
    const text = (
      screen.getByText(/^We may revise and update these Terms/).element()
        .textContent ?? ""
    ).replace(/\s+/g, " ");

    expect(text).toContain(
      "We may revise and update these Terms from time to time at our sole discretion. A change takes effect seven (7) days after we post it, unless the posting states a later date."
    );
    expect(screen.container.textContent).not.toContain("effective immediately");
    await expect
      .element(
        screen.getByRole("link", { name: "Donor Terms of Use (October 2026)" })
      )
      .toHaveAttribute("href", "/terms-of-use-2026-10");
  });
});

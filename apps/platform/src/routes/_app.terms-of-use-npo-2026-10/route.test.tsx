import { createRoutesStub } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import TermsNonprofits2026Oct from "./route";

const Stub = createRoutesStub([
  { path: "/terms-of-use-npo-2026-10", Component: TermsNonprofits2026Oct },
]);

describe("October 2026 nonprofit terms", () => {
  test("keep the October 23, 2026 text, give its January 4, 2027 end date and link the replacing and October 2024 versions", async () => {
    const screen = await render(
      <Stub initialEntries={["/terms-of-use-npo-2026-10"]} />
    );
    const text = screen.container.textContent;

    await expect
      .element(screen.getByText("Effective October 23, 2026", { exact: true }))
      .toBeVisible();
    expect(text).toContain(
      "effective from October 23, 2026 until January 4, 2027"
    );
    expect(text).toContain(
      "Registering on the Platform and receiving grants from Better Giving are free for NPOs"
    );
    expect(text).toContain("granted to the NPO on a monthly basis");
    expect(text).toContain(
      "all donations are automatically allocated to Savings"
    );
    await expect
      .element(
        screen.getByRole("link", {
          name: "Nonprofit Terms of Use (January 4, 2027)",
          exact: true,
        })
      )
      .toHaveAttribute("href", "/terms-of-use-npo-2027-01-04");
    await expect
      .element(
        screen.getByRole("link", {
          name: "Nonprofit Terms of Use (October 2024)",
        })
      )
      .toHaveAttribute("href", "/terms-of-use-npo-2024");
  });
});

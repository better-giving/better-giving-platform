import { createRoutesStub } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import TermsNonprofits2027Jan04 from "./route";

const Stub = createRoutesStub([
  { path: "/terms-of-use-npo-2027-01-04", Component: TermsNonprofits2027Jan04 },
]);

describe("January 4, 2027 nonprofit terms", () => {
  test("keep the January 4, 2027 text, give its January 11, 2027 end date and link the replacing and earlier versions", async () => {
    const screen = await render(
      <Stub initialEntries={["/terms-of-use-npo-2027-01-04"]} />
    );
    const text = screen.container.textContent;

    await expect
      .element(screen.getByText("Effective January 4, 2027", { exact: true }))
      .toBeVisible();
    expect(text).toContain(
      "effective from January 4, 2027 until January 11, 2027"
    );
    expect(text).toContain("There are no other fees or recurring charges.");
    expect(text).not.toContain("optional paid services");
    await expect
      .element(
        screen.getByRole("link", {
          name: "Nonprofit Terms of Use",
          exact: true,
        })
      )
      .toHaveAttribute("href", "/terms-of-use-npo");
    await expect
      .element(
        screen.getByRole("link", {
          name: "Nonprofit Terms of Use (October 2026)",
        })
      )
      .toHaveAttribute("href", "/terms-of-use-npo-2026-10");
    await expect
      .element(
        screen.getByRole("link", {
          name: "Nonprofit Terms of Use (October 2024)",
        })
      )
      .toHaveAttribute("href", "/terms-of-use-npo-2024");
  });
});

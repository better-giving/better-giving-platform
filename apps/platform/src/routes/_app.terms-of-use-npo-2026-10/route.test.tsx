import { createRoutesStub } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import TermsNonprofits2026Oct from "./route";

const Stub = createRoutesStub([
  { path: "/terms-of-use-npo-2026-10", Component: TermsNonprofits2026Oct },
]);

describe("prior nonprofit terms, October 2026", () => {
  test("keep the October 23, 2026 text, say when it stopped applying and link the current one", async () => {
    const screen = await render(
      <Stub initialEntries={["/terms-of-use-npo-2026-10"]} />
    );
    const text = screen.container.textContent;

    await expect
      .element(screen.getByText("Effective October 23, 2026", { exact: true }))
      .toBeVisible();
    expect(text).toContain(
      "effective from October 23, 2026 until December 18, 2026"
    );
    expect(text).toContain(
      "Registering on the Platform and receiving grants from Better Giving are free for NPOs"
    );
    expect(text).toContain("on October 23, 2026 and (ii) the date these Terms");
    await expect
      .element(
        screen.getByRole("link", {
          name: "Nonprofit Terms of Use",
          exact: true,
        })
      )
      .toHaveAttribute("href", "/terms-of-use-npo");
  });
});

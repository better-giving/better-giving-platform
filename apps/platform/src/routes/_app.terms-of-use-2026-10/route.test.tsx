import { createRoutesStub } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import TermsDonors2026Oct from "./route";

const Stub = createRoutesStub([
  { path: "/terms-of-use-2026-10", Component: TermsDonors2026Oct },
]);

describe("prior donor terms, October 2026", () => {
  test("keep the October 23, 2026 text, say when it stopped applying and link the current one", async () => {
    const screen = await render(
      <Stub initialEntries={["/terms-of-use-2026-10"]} />
    );
    const text = screen.container.textContent;

    await expect
      .element(screen.getByText("Effective October 23, 2026", { exact: true }))
      .toBeVisible();
    expect(text).toContain(
      "effective from October 23, 2026 until December 18, 2026"
    );
    expect(text).toContain("accepts donations and grants on their behalf");
    await expect
      .element(screen.getByRole("link", { name: "Donor Terms of Use" }))
      .toHaveAttribute("href", "/terms-of-use");
  });
});

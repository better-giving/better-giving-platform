import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { resp } from "@/helpers/https";

// the page's own server modules: the stub supplies its loader and action
vi.mock("./submit-action", () => ({ submit_action: vi.fn() }));
vi.mock("#/pages/registration/data/step-loader", () => ({
  step_loader: () => () => null,
}));

import Page from "./route";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const CLAIMED =
  "This Stripe account is now connected elsewhere on Better Giving. Connect a different account or add a bank account, then submit again.";

const stub = (action: () => unknown, reg: Record<string, unknown> = {}) =>
  createRoutesStub([
    {
      path: "/register/:reg_id/5",
      Component: Page as any,
      loader: () => ({ id: RID, status: "01", o_type: "501c3", ...reg }),
      action,
      ErrorBoundary: () => <p>error boundary</p>,
    },
  ]);

/** the summary's content width inside the wizard card at a 375 viewport:
 * 20px gutters, the card's 1px edges and its 16px inset each side */
const SUMMARY_AT_375 = 375 - 2 * (20 + 1 + 16);
const SLUG_30 = "harbor-light-food-bank-of-ohio";

/** right edge of the widest line `el`'s text renders on */
const widest_line_right = (el: Element) => {
  const range = document.createRange();
  range.selectNodeContents(el);
  return Math.max(...Array.from(range.getClientRects(), (r) => r.right));
};

describe("step 5 organization row", () => {
  afterEach(() => reset_viewport());

  test("shows no address while the application has no slug", async () => {
    const Stub = stub(vi.fn());
    const screen = await render(
      <Stub initialEntries={[`/register/${RID}/5`]} />
    );

    await expect
      .element(screen.getByText("Organization", { exact: true }))
      .toBeVisible();
    expect(screen.getByText("/org/").query()).toBeNull();
  });

  test("a 30-character slug sits below Update at 375, with better.giving whole", async () => {
    await page.viewport(375, 896);
    const Stub = stub(vi.fn(), { o_slug: SLUG_30 });
    const screen = await render(
      <div style={{ width: SUMMARY_AT_375 }}>
        <Stub initialEntries={[`/register/${RID}/5`]} />
      </div>
    );

    const address = screen.getByText(`better.giving/org/${SLUG_30}`);
    await expect.element(address).toBeVisible();
    const el = address.element();
    await document.fonts.ready;
    const row = el.closest("p")!.parentElement!.parentElement!;
    const update = page
      .elementLocator(row)
      .getByRole("link", { name: "Update" })
      .element()
      .getBoundingClientRect();

    expect(el.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      update.bottom
    );
    expect(el.closest("p")!.getBoundingClientRect().right).toBeGreaterThan(
      update.left
    );
    const host = document.createRange();
    host.selectNodeContents(el.firstChild!);
    expect(host.toString()).toBe("better.giving");
    expect(host.getClientRects()).toHaveLength(1);
    expect(widest_line_right(el)).toBeLessThanOrEqual(
      row.getBoundingClientRect().right
    );
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  });
});

describe("step 5 summary", () => {
  // the paragraph over the rows is for a rejected application to act on; an
  // empty one left a gap under the heading for everyone else
  test("only a rejected application is told how to send it again", async () => {
    const at = (status: string) => {
      const Stub = stub(vi.fn(), { status });
      return render(<Stub initialEntries={[`/register/${RID}/5`]} />);
    };
    const rejected = await at("04");
    await expect
      .element(rejected.getByText(/If you are happy with the details/))
      .toBeVisible();
    await cleanup();

    const in_review = await at("02");
    await expect
      .element(
        in_review.getByText("Your application has been submitted for review")
      )
      .toBeVisible();
    const heading = in_review.getByText("Summary", { exact: true }).element();
    expect(heading.nextElementSibling?.tagName).not.toBe("P");
  });

  test("a refused submit keeps the summary up and says why beside Continue", async () => {
    const Stub = stub(() => resp.fail(409, CLAIMED));
    const screen = await render(
      <Stub initialEntries={[`/register/${RID}/5`]} />
    );

    await screen.getByRole("button", { name: "Continue", exact: true }).click();

    await expect.element(screen.getByRole("alert")).toHaveTextContent(CLAIMED);
    await expect
      .element(screen.getByText("Summary", { exact: true }))
      .toBeVisible();
    expect(screen.getByText("error boundary").query()).toBeNull();
    // the press is the applicant's to make again once they've fixed banking
    await expect
      .element(screen.getByRole("button", { name: "Continue", exact: true }))
      .toBeEnabled();
  });
});

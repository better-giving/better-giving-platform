import { createRoutesStub, Outlet, useFetcher } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import type { IReg } from "@/reg";

// the outer layout's server loader: the stub supplies its own
vi.mock("../_app.register/api", () => ({ loader: vi.fn() }));

import Register from "../_app.register/route";
import Steps from "./route";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";

/** the summary's submit */
function Submit() {
  const fetcher = useFetcher({ key: "reg-sub" });
  return (
    <fetcher.Form method="POST">
      <p>summary</p>
      <button type="submit">Submit</button>
    </fetcher.Form>
  );
}

const render_wizard = (
  step = "2",
  reg: Partial<IReg> = {},
  action: () => unknown = () => null
) => {
  const Stub = createRoutesStub([
    {
      path: "/register",
      Component: Register as any,
      loader: () => ({ id: "u1", email: "jane@test.com" }),
      children: [
        {
          id: "routes/_app.register.$reg_id",
          path: ":reg_id",
          Component: Outlet,
          loader: () => ({
            reg: {
              id: RID,
              status: "01",
              o_type: "501c3",
              o_ein: "123456789",
              ...reg,
            },
            user: { id: "u1", email: "jane@test.com" },
            connect_routing: true,
          }),
          children: [
            {
              Component: Steps as any,
              children: [
                { path: "2", Component: () => <p>step two</p> },
                { path: "3", Component: () => <p>step three</p> },
                { path: "5", Component: Submit, action },
              ],
            },
          ],
        },
      ],
    },
  ]);
  return render(<Stub initialEntries={[`/register/${RID}/${step}`]} />);
};

describe("registration wizard at 375", () => {
  afterEach(() => reset_viewport());

  test("never scrolls sideways", async () => {
    await page.viewport(375, 896);
    const screen = await render_wizard();
    await expect.element(screen.getByText("step two")).toBeVisible();

    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
  });
});

describe("registration stepper", () => {
  test("sits beside a step and not beside the summary, which lists the same parts", async () => {
    const step = await render_wizard();
    await expect.element(step.getByText("step two")).toBeVisible();
    expect(step.getByText("Banking").query()).not.toBeNull();
    await cleanup();

    const summary = await render_wizard("5");
    await expect.element(summary.getByText("summary")).toBeVisible();
    expect(summary.getByText("Banking").query()).toBeNull();
    await expect.element(summary.getByText(RID)).toBeVisible();
  });
});

describe("registration facts", () => {
  test("the organization type can't be changed while the application is being submitted", async () => {
    let release = () => {};
    const action = vi.fn(
      () =>
        new Promise<null>((resolve) => {
          release = () => resolve(null);
        })
    );
    const screen = await render_wizard("5", {}, action);
    const change = screen.getByRole("link", {
      name: "Change organization type",
    });
    await expect.element(change).toHaveAttribute("aria-disabled", "false");

    await screen.getByRole("button", { name: "Submit" }).click();

    await expect.element(change).toHaveAttribute("aria-disabled", "true");
    (change.element() as HTMLElement).click();
    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce());
    release();
    // still on the summary, and Change works again
    await expect.element(change).toHaveAttribute("aria-disabled", "false");
  });

  test("the registration number is left to the form on the step that asks for it", async () => {
    const reg = {
      o_type: "other",
      o_hq_country: "Cambodia",
      o_registration_number: "cg072152017",
    } as const;
    const asks = await render_wizard("3", reg);
    await expect.element(asks.getByText("Cambodia")).toBeVisible();
    expect(asks.getByText("CG072152017").query()).toBeNull();
    await cleanup();

    const other = await render_wizard("2", reg);
    await expect.element(other.getByText("CG072152017")).toBeVisible();
  });
});

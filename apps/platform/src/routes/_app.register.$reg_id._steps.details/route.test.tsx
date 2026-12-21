import { createRoutesStub, Outlet } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { resp } from "@/helpers/https";

// the page's own server modules: the stub supplies its loader and action
vi.mock("#/pages/registration/data/step-loader", () => ({
  step_loader: () => () => null,
}));
vi.mock("#/pages/registration/update-action", () => ({
  update_action: () => vi.fn(),
}));

import Page from "./route";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";

/** path b with org details answered */
const REG = {
  id: RID,
  r_id: "jane@test.com",
  status: "01",
  o_type: "us-model-c",
  r_first_name: "Jane",
  r_last_name: "Doe",
  o_name: "Westside Tenants Mutual Aid",
  r_org_role: "ceo",
  rm: "search-engines",
  o_website: "https://westsidetenants.org",
  o_hq_country: "United States",
  o_designation: "Charity",
  o_active_in_countries: [],
};

const ANSWERED = {
  o_responsible_individuals: [
    {
      name: "Maria Lopez",
      role: "Organizer",
      email: "maria@westsidetenants.org",
      id_doc: "https://docs.test/maria-id.pdf",
    },
  ],
  o_w9_doc_eid: "doc-group-1",
  o_budget_amount: 48000,
  o_budget_costs: "Rent help",
  o_payout_holder_name: "Maria Lopez",
};

interface IStubRoutes {
  action?: (args: { request: Request }) => unknown;
  w9_start?: (args: { request: Request }) => unknown;
  reg?: Record<string, unknown>;
}

const render_step = async ({
  action = vi.fn(),
  w9_start = vi.fn(),
  reg = {},
}: IStubRoutes = {}) => {
  const Stub = createRoutesStub([
    {
      id: "routes/_app.register.$reg_id",
      path: "/register/:reg_id",
      Component: Outlet,
      loader: () => ({ connect_routing: true }),
      children: [
        {
          path: "details",
          Component: Page as any,
          loader: () => ({ ...REG, ...reg }),
          action,
        },
        { path: "w9-start", action: w9_start },
        { path: "3", Component: () => <p>step three</p> },
      ],
    },
  ]);
  const screen = await render(
    <Stub initialEntries={[`/register/${RID}/details`]} />
  );
  await expect
    .element(screen.getByRole("heading", { name: "Project details" }))
    .toBeVisible();
  return screen;
};

afterEach(async () => {
  await cleanup();
  await reset_viewport();
  sessionStorage.clear();
});

describe("path b project step", () => {
  test("starts with one responsible person, who can't be removed until another is added", async () => {
    const screen = await render_step();

    await expect
      .element(screen.getByRole("group", { name: "Person 1" }))
      .toBeVisible();
    expect(screen.getByRole("group", { name: "Person 2" }).query()).toBeNull();
    expect(
      screen.getByRole("button", { name: /^Remove person/ }).query()
    ).toBeNull();

    await screen.getByRole("button", { name: "Add another person" }).click();

    await expect
      .element(screen.getByRole("group", { name: "Person 2" }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Remove person 2" }).click();
    await expect
      .element(screen.getByRole("group", { name: "Person 2" }))
      .not.toBeInTheDocument();
  });

  test("saves a budget summary in whole dollars, and pays out to the chosen person", async () => {
    let body: unknown;
    const action = vi.fn(async ({ request }: { request: Request }) => {
      body = await request.json();
      return null;
    });
    const screen = await render_step({ action, reg: ANSWERED });

    await screen
      .getByLabelText("Expected budget for the next 12 months")
      .fill("52,500");
    await screen.getByRole("button", { name: "Continue", exact: true }).click();

    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(body).toEqual({
      update_type: "fs-details",
      o_responsible_individuals: ANSWERED.o_responsible_individuals,
      o_budget_doc: null,
      o_budget_amount: 52500,
      o_budget_costs: "Rent help",
      o_payout_holder_name: "Maria Lopez",
    });
  });

  test("asks for the w-9 before it moves on", async () => {
    const action = vi.fn();
    const screen = await render_step({
      action,
      reg: { ...ANSWERED, o_w9_doc_eid: null },
    });

    await screen.getByRole("button", { name: "Continue", exact: true }).click();

    await expect
      .element(screen.getByText("required", { exact: true }))
      .toBeVisible();
    expect(action).not.toHaveBeenCalled();
  });

  test("says the w-9 couldn't open, and to try again later", async () => {
    const w9_start = vi.fn(() =>
      resp.fail(502, "We couldn't open the W-9. Please try again later.")
    );
    const screen = await render_step({ w9_start });

    await screen.getByRole("button", { name: "Fill and sign W-9" }).click();

    await expect
      .element(
        screen.getByText("We couldn't open the W-9. Please try again later.")
      )
      .toBeVisible();
    expect(w9_start).toHaveBeenCalledOnce();
  });

  test("offers the signed w-9 for download through the document route", async () => {
    const screen = await render_step({ reg: ANSWERED });

    await expect.element(screen.getByText("W-9 signed")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: /^Download/ }))
      .toHaveAttribute("href", "/api/anvil-doc/doc-group-1");
  });
});

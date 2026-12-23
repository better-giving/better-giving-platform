import { createRoutesStub, Outlet, redirect } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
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

const REG = {
  id: RID,
  r_id: "jane@test.com",
  status: "01",
  o_type: "501c3",
  o_ein: "123456789",
  r_first_name: "Jane",
  r_last_name: "Doe",
  r_contact_number: "1234567890",
  o_name: "Harbor Light Food Bank",
  r_org_role: "ceo",
  rm: "search-engines",
  o_hq_country: "United States",
};

const render_step = async (
  action: (args: { request: Request }) => unknown,
  reg: Record<string, unknown> = {}
) => {
  const Stub = createRoutesStub([
    {
      id: "routes/_app.register.$reg_id",
      path: "/register/:reg_id",
      Component: Outlet,
      loader: () => ({ connect_routing: true }),
      children: [
        {
          path: "1",
          Component: Page as any,
          loader: () => ({ ...REG, ...reg }),
          action,
        },
        { path: "2", Component: () => <p>step two</p> },
      ],
    },
  ]);
  const screen = await render(<Stub initialEntries={[`/register/${RID}/1`]} />);
  await expect.element(screen.getByLabelText("First name")).toBeVisible();
  return { screen };
};

afterEach(async () => {
  await cleanup();
});

describe("step 1 server refusals", () => {
  test("focuses repeated identical server refusals, clears the notice on client error, then advances on retry", async () => {
    const bodies: unknown[] = [];
    const action = vi
      .fn(async ({ request }: { request: Request }) => {
        bodies.push(await request.json());
        return redirect(`/register/${RID}/2`);
      })
      .mockImplementationOnce(async ({ request }: { request: Request }) => {
        bodies.push(await request.json());
        return resp.fail(400, "invalid reference number");
      })
      .mockImplementationOnce(async ({ request }: { request: Request }) => {
        bodies.push(await request.json());
        return resp.fail(400, "invalid reference number");
      });
    const { screen } = await render_step(action);
    const first_name = screen.getByLabelText("First name");
    const submit_btn = screen.getByRole("button", {
      name: "Continue",
      exact: true,
    });

    await first_name.fill("Janet");
    await submit_btn.click();

    const notice = screen.getByRole("alert");
    await expect.element(notice).toBeVisible();
    await expect.element(notice).toHaveTextContent("invalid reference number");
    await expect.element(notice).toHaveFocus();

    // second identical refusal still moves focus back from Continue to the alert
    await submit_btn.click();
    await expect.element(notice).toHaveFocus();

    // a client validation error clears the stale server notice
    await first_name.clear();
    await submit_btn.click();
    await expect.element(notice).not.toBeInTheDocument();
    await expect.element(first_name).toHaveFocus();

    await first_name.fill("Janet");
    await submit_btn.click();

    await expect.element(screen.getByText("step two")).toBeVisible();
    expect(action).toHaveBeenCalledTimes(3);
    expect(bodies[2]).toEqual({
      update_type: "contact",
      r_first_name: "Janet",
    });
  });
});

describe("optional phone number", () => {
  const INTL = {
    o_type: "other",
    o_ein: null,
    o_registration_number: "abc123",
    o_hq_country: "Philippines",
  };

  const setup = async (reg: Record<string, unknown>) => {
    const bodies: unknown[] = [];
    const { screen } = await render_step(async ({ request }) => {
      bodies.push(await request.json());
      return redirect(`/register/${RID}/2`);
    }, reg);
    return {
      bodies,
      screen,
      phone: screen.getByLabelText("Phone number"),
      submit_btn: screen.getByRole("button", { name: "Continue", exact: true }),
    };
  };

  test.each([
    ["us", {}],
    ["international", INTL],
  ])("%s applicant continues with none", async (_, reg) => {
    const { bodies, screen, submit_btn } = await setup({
      ...reg,
      r_contact_number: null,
    });

    await screen.getByLabelText("First name").fill("Janet");
    await submit_btn.click();

    await expect.element(screen.getByText("step two")).toBeVisible();
    expect(bodies).toEqual([{ update_type: "contact", r_first_name: "Janet" }]);
  });

  test("saves a first number", async () => {
    const { bodies, screen, phone, submit_btn } = await setup({
      r_contact_number: null,
    });

    await phone.fill("5550100");
    await submit_btn.click();

    await expect.element(screen.getByText("step two")).toBeVisible();
    expect(bodies).toEqual([
      { update_type: "contact", r_contact_number: "5550100" },
    ]);
  });

  test("clears a saved number", async () => {
    const { bodies, screen, phone, submit_btn } = await setup({});

    await phone.clear();
    await submit_btn.click();

    await expect.element(screen.getByText("step two")).toBeVisible();
    expect(bodies).toEqual([{ update_type: "contact", r_contact_number: "" }]);
  });
});

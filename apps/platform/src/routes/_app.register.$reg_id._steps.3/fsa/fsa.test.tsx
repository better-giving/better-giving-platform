import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

vi.mock("#/helpers/upload-file", () => ({
  uploadFile: vi.fn(),
  upload_document: vi.fn(),
}));

import { createRoutesStub } from "react-router";
import type { IReg } from "@/reg";
import { FsaForm } from "./index";

const posted = { body: null as unknown };

async function render_form(reg: Partial<IReg>) {
  posted.body = null;
  const Stub = createRoutesStub([
    {
      path: "/register/:reg_id",
      HydrateFallback: () => null,
      children: [
        {
          path: "3",
          Component: () => <FsaForm reg={{ id: "r1", ...reg } as IReg} />,
        },
        {
          path: "3/fsa",
          action: async ({ request }) => {
            posted.body = await request.json();
            return null;
          },
        },
        { path: "details", Component: () => <p>project</p> },
      ],
    },
  ]);
  return render(<Stub initialEntries={["/register/r1/3"]} />);
}

type TScreen = Awaited<ReturnType<typeof render_form>>;

const fill_attachment = async (screen: TScreen) => {
  await screen.getByLabelText(/^Project name/).fill("River cleanup");
  await screen.getByLabelText(/^Purpose/).fill("Clean the river");
  await screen.getByLabelText(/^Main activities/).fill("Weekly cleanups");
  await screen.getByLabelText(/^Countries and locations/).fill("Sacramento");
  await screen
    .getByLabelText(/^How results are made public/)
    .fill("A yearly report");
};

describe("FsaForm", () => {
  it("another country: focuses the first invalid FileDropzone (proof of identity)", async () => {
    const screen = await render_form({
      o_type: "other",
      o_name: "Org",
      o_hq_country: "Kenya",
      o_registration_number: "reg-12345",
    });

    // the grantee's text answers above the dropzones are filled, so the first
    // invalid field is the proof of identity whatever is wrong below it
    await screen.getByLabelText(/^Entity type/).fill("Trust");

    await screen.getByRole("button", { name: /sign/i }).click();

    // focus-on-error lands on the drop area, the part that is role=button and
    // carries the name derived from the visible label — the root announces
    // nothing, and the hidden input is aria-hidden by zag's own design.
    await vi.waitFor(() => {
      const active = document.activeElement;
      const dropzone = screen.container.querySelectorAll(
        "[data-scope='file-upload'][data-part='dropzone']"
      )[0];
      expect(active).toBe(dropzone);
      expect(active?.getAttribute("aria-label")).toBe("Government issued ID");
    });
  });

  it("path b: carries budget and people from the project step and signs over attachment a", async () => {
    const screen = await render_form({
      o_type: "us-model-c",
      o_name: "Friends of the River",
      o_legal_entity_type: "Unincorporated association",
      o_jurisdiction: "California",
      o_budget_amount: 48000,
      o_budget_costs: "Boats and gloves",
      o_responsible_individuals: [
        {
          name: "Maria Lopez",
          role: "Treasurer",
          email: "maria@example.com",
          id_doc: "r2://private/docs/u/id.pdf",
        },
      ],
    });

    await expect.element(screen.getByText("$48,000 USD")).toBeVisible();
    await expect
      .element(screen.getByText("Maria Lopez · Treasurer"))
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("link", {
          name: "Edit in Project: Responsible individuals",
        })
      )
      .toHaveAttribute("href", "/register/r1/details");
    expect(screen.getByLabelText(/^Expected budget/).query()).toBeNull();

    await fill_attachment(screen);
    await screen.getByRole("button", { name: "Sign" }).click();

    await vi.waitFor(() => expect(posted.body).not.toBeNull());
    expect(posted.body).toEqual({
      o_legal_name: "Friends of the River",
      o_legal_entity_type: "Unincorporated association",
      o_jurisdiction: "California",
      o_registration_number: "",
      o_project_name: "River cleanup",
      o_project_purpose: "Clean the river",
      o_project_activities: "Weekly cleanups",
      o_project_locations: "Sacramento",
      o_results_publication: "A yearly report",
    });
  });

  it("path a: types budget and people, with the grantee read off its documents", async () => {
    const screen = await render_form({
      o_type: "us-npo-no-irs-letter",
      o_name: "Texas Helpers Inc",
      o_ein: "123456789",
      o_incorporation_state: "Texas",
    });

    expect(screen.getByLabelText(/registration number/i).query()).toBeNull();

    await fill_attachment(screen);
    await screen.getByRole("button", { name: "Sign" }).click();
    await expect
      .element(screen.getByLabelText(/^Expected budget/))
      .toHaveFocus();
    expect(posted.body).toBeNull();

    await screen.getByLabelText(/^Expected budget/).fill("$20,000 for food");
    await screen
      .getByLabelText(/^Responsible individuals/)
      .fill("Ann Lee, director");
    await screen.getByRole("button", { name: "Sign" }).click();

    await vi.waitFor(() => expect(posted.body).not.toBeNull());
    expect(posted.body).toMatchObject({
      o_legal_name: "Texas Helpers Inc",
      o_legal_entity_type: "Nonprofit corporation",
      o_jurisdiction: "Texas",
      o_project_budget_summary: "$20,000 for food",
      o_project_individuals: "Ann Lee, director",
    });
    expect(posted.body).not.toHaveProperty("o_registration_number");
  });
});

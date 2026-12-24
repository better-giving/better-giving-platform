import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

vi.mock("#/helpers/upload-file", () => ({
  uploadFile: vi.fn(),
  upload_document: vi.fn(),
}));

import { createRoutesStub, useNavigate } from "react-router";
import { ProjectForm } from "#/routes/_app.register.$reg_id._steps.details/project-form";
import type { IReg } from "@/reg";
import { InternationalFsaForm } from "./international";
import { FsaForm } from "./index";

const posted = { body: null as unknown };

async function render_form(reg: Partial<IReg>) {
  posted.body = null;
  const application = { id: "r1", ...reg } as IReg;
  const Agreement = reg.o_type === "other" ? InternationalFsaForm : FsaForm;
  const Stub = createRoutesStub([
    {
      path: "/register/:reg_id",
      HydrateFallback: () => null,
      children: [
        {
          path: "3",
          Component: () => <Agreement reg={application} />,
        },
        {
          path: "3/fsa",
          action: async ({ request }) => {
            posted.body = await request.json();
            return null;
          },
        },
        { path: "4", Component: () => <p>Banking</p> },
        {
          path: "details",
          Component: function Project() {
            const navigate = useNavigate();
            return (
              <ProjectForm
                reg={application}
                busy={false}
                done
                clear_refusal={vi.fn()}
                submit={(update) => {
                  if (update.update_type === "fs-details") {
                    application.o_payout_holder_type =
                      update.o_payout_holder_type;
                    application.o_payout_holder_name =
                      update.o_payout_holder_name;
                    navigate("../3");
                  }
                }}
              />
            );
          },
        },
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
  await screen.getByLabelText(/^Project locations/).fill("Sacramento");
  await screen
    .getByLabelText(/^How results are made public/)
    .fill("A yearly report");
};

const INTERNATIONAL = {
  o_type: "other",
  o_name: "Org",
  o_hq_country: "Kenya",
  o_registration_number: "reg-12345",
  o_legal_entity_type: "Trust",
  o_project_description: "River cleanup",
  r_proof_of_identity: "https://docs.test/id.pdf",
  o_proof_of_reg: "https://docs.test/registration.pdf",
} as const;

describe("InternationalFsaForm", () => {
  it("continues to banking with a signed agreement", async () => {
    const screen = await render_form({
      ...INTERNATIONAL,
      o_fsa_signed_doc_url: "https://docs.test/signed.pdf",
    });

    await screen.getByRole("button", { name: "Continue" }).click();

    await expect.element(screen.getByText("Banking")).toBeVisible();
    expect(posted.body).toBeNull();
  });

  it("asks for one project description and sends only its own answers", async () => {
    const screen = await render_form(INTERNATIONAL);

    const about = screen.getByLabelText(/charitable activities/i);
    await about.clear();
    await screen.getByRole("button", { name: "Sign" }).click();
    await expect.element(about).toHaveFocus();
    expect(posted.body).toBeNull();

    await about.fill("Clean the river");
    await screen.getByRole("button", { name: "Sign" }).click();
    await vi.waitFor(() =>
      expect(posted.body).toEqual({
        o_registration_number: "reg-12345",
        o_legal_entity_type: "Trust",
        o_project_description: "Clean the river",
        r_proof_of_identity: INTERNATIONAL.r_proof_of_identity,
        o_proof_of_reg: INTERNATIONAL.o_proof_of_reg,
      })
    );
  });

  it("focuses the first invalid FileDropzone (proof of identity)", async () => {
    const screen = await render_form({
      ...INTERNATIONAL,
      r_proof_of_identity: undefined,
    });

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
});

/** path a, released by staff, with a packet waiting for its signature */
const RELEASED = {
  o_type: "us-npo-no-irs-letter",
  o_name: "Texas Helpers Inc",
  o_incorporation_state: "Texas",
  o_project_name: "River cleanup",
  o_project_purpose: "Clean the river",
  o_project_activities: "Weekly cleanups",
  o_project_locations: "Texas",
  o_project_budget_summary: "$20,000 for supplies",
  o_project_individuals: "Ann Lee, director",
  o_results_publication: "A yearly report",
  fsa_released_at: "2026-12-24T10:00:00Z",
  o_fsa_signing_url: "#resume-signature",
} as const;

describe("FsaForm", () => {
  it("resumes an unchanged signing link without creating another packet", async () => {
    const screen = await render_form(RELEASED);
    const original = location.href;
    try {
      await screen.getByRole("button", { name: "Sign" }).click();
      await vi.waitFor(() => expect(location.hash).toBe("#resume-signature"));
      expect(posted.body).toBeNull();
    } finally {
      history.replaceState(history.state, "", original);
    }
  });

  it("submits an edited answer for review instead of resuming the old signing link", async () => {
    const screen = await render_form(RELEASED);
    const original = location.href;
    try {
      await screen.getByLabelText(/^Purpose/).fill("Clean the whole river");
      await screen.getByRole("button", { name: "Submit for review" }).click();
      await vi.waitFor(() =>
        expect(posted.body).toMatchObject({
          o_project_purpose: "Clean the whole river",
        })
      );
      expect(location.hash).not.toBe("#resume-signature");
    } finally {
      history.replaceState(history.state, "", original);
    }
  });

  it("continues to banking with a signed agreement and unchanged answers", async () => {
    const screen = await render_form({
      ...RELEASED,
      o_fsa_signed_doc_url: "https://docs.test/signed.pdf",
    });

    await expect
      .element(
        screen.getByText(/you signed this agreement.*sign the agreement again/i)
      )
      .toBeVisible();
    await screen.getByRole("button", { name: "Continue" }).click();

    await expect.element(screen.getByText("Banking")).toBeVisible();
    expect(posted.body).toBeNull();
  });

  it("path b: an individual moves a responsible individual's account to their legal name before resuming signing", async () => {
    const screen = await render_form({
      o_type: "us-model-c",
      o_name: "Maria Lopez",
      o_legal_entity_type: "Individual",
      o_legal_name: "Maria Lopez",
      o_payout_holder_type: "person",
      o_payout_holder_name: "Maria Lopez",
      fsa_released_at: "2026-12-24T10:00:00Z",
      o_fsa_signing_url: "#resume-signing",
      o_budget_amount: 48000,
      o_budget_costs: "Boats and gloves",
      o_w9_doc_eid: "doc-group-1",
      o_responsible_individuals: [
        {
          name: "Maria Lopez",
          role: "Treasurer",
          email: "maria@example.com",
          id_doc: "https://docs.test/maria-id.pdf",
        },
      ],
    });
    const sign = screen.getByRole("button", { name: "Sign" });
    await expect.element(sign).toBeDisabled();
    await screen.getByRole("link", { name: "Back" }).click();
    await expect
      .element(screen.getByRole("radio", { name: "A responsible individual" }))
      .toBeDisabled();
    const next = screen.getByRole("button", { name: "Continue" });
    await expect.element(next).toBeDisabled();
    await screen
      .getByRole("radio", {
        name: "The legal name on your agreement: Maria Lopez",
      })
      .click();
    await next.click();
    await expect.element(sign).toBeEnabled();
    const original = location.href;
    try {
      await sign.click();
      await vi.waitFor(() => expect(location.hash).toBe("#resume-signing"));
      expect(posted.body).toBeNull();
    } finally {
      history.replaceState(history.state, "", original);
    }
  });

  it.each(["us-model-c", "us-npo-no-irs-letter"] as const)(
    "keeps %s at review until staff release, even with a stored agreement",
    async (o_type) => {
      const screen = await render_form({
        o_type,
        status: "01",
        o_name: "River cleanup",
        o_legal_entity_type:
          o_type === "us-model-c" ? "Individual" : "Nonprofit corporation",
        o_jurisdiction: "Texas",
        o_project_budget_summary: "$20,000 for supplies",
        o_project_individuals: "Ann Lee, director",
        fsa_review_requested_at: "2026-12-24T09:00:00Z",
        o_fsa_signing_url: "#expired",
        o_fsa_signed_doc_url: "https://docs.test/expired.pdf",
      });
      await expect
        .element(screen.getByText(/Your application is saved/))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Awaiting review" }))
        .toBeDisabled();
      expect(
        screen.getByRole("link", { name: /Signed fiscal/ }).query()
      ).toBeNull();
      await fill_attachment(screen);
      await screen.getByRole("button", { name: "Submit for review" }).click();
      await vi.waitFor(() =>
        expect(posted.body).toMatchObject({ o_project_name: "River cleanup" })
      );
    }
  );

  it("path b: carries budget and people from the project step and submits attachment a for review", async () => {
    const screen = await render_form({
      o_type: "us-model-c",
      o_name: "Friends of the River",
      o_payout_holder_type: "person",
      o_payout_holder_name: "Maria Lopez",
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

    const entity = screen.getByRole("combobox", { name: "Entity type" });
    await entity.click();
    const choices = page.getByRole("option");
    await expect.element(choices.first()).toBeVisible();
    expect(
      choices
        .elements()
        .map((el) => el.textContent)
        .sort()
    ).toEqual([
      "Corporation",
      "Individual",
      "Limited liability company",
      "Unincorporated association",
    ]);
    await page
      .getByRole("option", { name: "Limited liability company" })
      .click();
    await expect
      .element(entity)
      .toHaveAccessibleDescription(
        /Select Back and choose the legal name under Payouts/
      );
    await expect
      .element(screen.getByRole("button", { name: "Submit for review" }))
      .toBeDisabled();
    await entity.click();
    await page
      .getByRole("option", { name: "Unincorporated association" })
      .click();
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
    await screen.getByRole("button", { name: "Submit for review" }).click();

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
    await screen.getByRole("combobox", { name: "Entity type" }).click();
    const nonprofit = page.getByRole("option", {
      name: "Nonprofit corporation",
    });
    await expect.element(nonprofit).toBeVisible();
    expect(page.getByRole("option").elements()).toHaveLength(1);
    await nonprofit.click();

    await fill_attachment(screen);
    await screen.getByRole("button", { name: "Submit for review" }).click();
    await expect
      .element(screen.getByLabelText(/^Expected budget/))
      .toHaveFocus();
    expect(posted.body).toBeNull();

    await screen.getByLabelText(/^Expected budget/).fill("$20,000 for food");
    await screen
      .getByLabelText(/^Responsible individuals/)
      .fill("Ann Lee, director");
    await screen.getByRole("button", { name: "Submit for review" }).click();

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

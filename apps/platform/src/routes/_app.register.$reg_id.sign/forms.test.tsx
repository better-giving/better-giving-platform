import { createRoutesStub } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { resp } from "@/helpers/https";
import type { IReg } from "@/reg";
import { InternationalForm } from "./international-form";
import { UsForm } from "./us-form";
import { W9Form } from "./w9-form";

const posted = { body: null as unknown };

async function render_form(reg: Partial<IReg>) {
  posted.body = null;
  const application = { id: "r1", status: "02", ...reg } as IReg;
  const Agreement = reg.o_type === "other" ? InternationalForm : UsForm;
  const Stub = createRoutesStub([
    {
      path: "/register/:reg_id/sign",
      Component: () => <Agreement reg={application} />,
      HydrateFallback: () => null,
      action: async ({ request }) => {
        posted.body = await request.json();
        return null;
      },
    },
  ]);
  return render(<Stub initialEntries={["/register/r1/sign"]} />);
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

/** the hash stands in for anvil's link, so following it stays on the page */
async function with_location_restored(run: () => Promise<void>) {
  const original = location.href;
  try {
    await run();
  } finally {
    history.replaceState(history.state, "", original);
  }
}

describe("InternationalForm", () => {
  it("asks only for what the agreement prints and staff did not review", async () => {
    const screen = await render_form({
      o_type: "other",
      o_name: "Org",
      o_hq_country: "Kenya",
      o_registration_number: "reg-12345",
      r_proof_of_identity: "https://docs.test/id.pdf",
      o_proof_of_reg: "https://docs.test/registration.pdf",
    });

    await screen.getByLabelText(/legal entity/i).fill("Trust");
    await screen.getByRole("button", { name: "Sign agreement" }).click();
    const about = screen.getByLabelText(/charitable activities/i);
    await expect.element(about).toHaveFocus();
    expect(posted.body).toBeNull();

    await about.fill("Clean the river");
    await screen.getByRole("button", { name: "Sign agreement" }).click();
    await vi.waitFor(() =>
      expect(posted.body).toEqual({
        o_legal_entity_type: "Trust",
        o_project_description: "Clean the river",
      })
    );
  });
});

/** path a, sent its agreement, with a packet waiting for its signature */
const WITH_PACKET = {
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

const PATH_B = {
  o_type: "us-model-c",
  o_name: "Friends of the River",
  o_payout_holder_type: "grantee",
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
} as const satisfies Partial<IReg>;

describe("UsForm", () => {
  it("resumes an unchanged signing link without creating another packet", async () => {
    const screen = await render_form(WITH_PACKET);
    await with_location_restored(async () => {
      await screen.getByRole("button", { name: "Sign agreement" }).click();
      await vi.waitFor(() => expect(location.hash).toBe("#resume-signature"));
      expect(posted.body).toBeNull();
    });
  });

  it("sends an edited answer instead of resuming the old signing link", async () => {
    const screen = await render_form(WITH_PACKET);
    await with_location_restored(async () => {
      await screen.getByLabelText(/^Purpose/).fill("Clean the whole river");
      await screen.getByRole("button", { name: "Sign agreement" }).click();
      await vi.waitFor(() =>
        expect(posted.body).toMatchObject({
          o_project_purpose: "Clean the whole river",
        })
      );
      expect(location.hash).not.toBe("#resume-signature");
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
    await screen.getByRole("button", { name: "Sign agreement" }).click();
    await expect
      .element(screen.getByLabelText(/^Expected budget/))
      .toHaveFocus();
    expect(posted.body).toBeNull();

    await screen.getByLabelText(/^Expected budget/).fill("$20,000 for food");
    await screen
      .getByLabelText(/^Responsible individuals/)
      .fill("Ann Lee, director");
    await screen.getByRole("button", { name: "Sign agreement" }).click();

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

  it("path b: shows the reviewed budget and people", async () => {
    const screen = await render_form(PATH_B);

    await screen.getByRole("combobox", { name: "Entity type" }).click();
    await page
      .getByRole("option", { name: "Limited liability company" })
      .click();
    await expect.element(screen.getByText("$48,000 USD")).toBeVisible();
    await expect
      .element(screen.getByText("Maria Lopez · Treasurer"))
      .toBeVisible();
    expect(screen.getByLabelText(/^Expected budget/).query()).toBeNull();

    await fill_attachment(screen);
    await screen.getByRole("button", { name: "Sign agreement" }).click();

    await vi.waitFor(() => expect(posted.body).not.toBeNull());
    expect(posted.body).toEqual({
      o_legal_name: "Friends of the River",
      o_legal_entity_type: "Limited liability company",
      o_jurisdiction: "California",
      o_registration_number: "",
      o_project_name: "River cleanup",
      o_project_purpose: "Clean the river",
      o_project_activities: "Weekly cleanups",
      o_project_locations: "Sacramento",
      o_results_publication: "A yearly report",
    });
  });

  it("path b: payouts to a person leave one entity type, already chosen", async () => {
    const screen = await render_form({
      ...PATH_B,
      o_payout_holder_type: "person",
      o_payout_holder_name: "Maria Lopez",
    });

    await expect
      .element(screen.getByRole("combobox", { name: "Entity type" }))
      .toHaveTextContent("Unincorporated association");
    await expect
      .element(screen.getByText(/Payouts go to a person/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Sign agreement" }))
      .toBeVisible();
  });
});

describe("W9Form", () => {
  it("asks for the W-9, and says why one that can't be opened didn't", async () => {
    const why = "We couldn't open the W-9. Try again later.";
    const asked = vi.fn();
    const Stub = createRoutesStub([
      {
        path: "/register/:reg_id/sign",
        Component: W9Form,
        action: async ({ request }) => {
          asked((await request.formData()).get("doc"));
          return resp.fail(502, why);
        },
      },
    ]);
    const screen = await render(
      <Stub initialEntries={["/register/r1/sign"]} />
    );
    const open = screen.getByRole("button", { name: "Open the W-9" });

    await open.click();

    await expect.element(screen.getByText(why)).toBeVisible();
    expect(asked).toHaveBeenCalledExactlyOnceWith("w9");
    await expect.element(open).toBeEnabled();
  });
});

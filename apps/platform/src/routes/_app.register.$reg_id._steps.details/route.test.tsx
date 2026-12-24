import { createRoutesStub, Outlet } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { upload_document } from "#/helpers/upload-file";
import { resp } from "@/helpers/https";

vi.mock("#/helpers/upload-file", () => ({ upload_document: vi.fn() }));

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
  o_budget_amount: 48000,
  o_budget_costs: "Rent help",
  o_payout_holder_type: "person",
  o_payout_holder_name: "Maria Lopez",
};

interface IStubRoutes {
  action?: (args: { request: Request }) => unknown;
  reg?: Record<string, unknown>;
}

const render_step = async ({
  action = vi.fn(),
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
        { path: "4", Component: () => <p>banking</p> },
      ],
    },
  ]);
  const screen = await render(
    <Stub initialEntries={[`/register/${RID}/details`]} />
  );
  await expect
    .element(
      screen.getByRole("heading", {
        name: /^(Project details|Corporation documents)$/,
      })
    )
    .toBeVisible();
  return screen;
};

function pick(container: HTMLElement, index: number, file: File) {
  const input =
    container.querySelectorAll<HTMLInputElement>("input[type=file]")[index]!;
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function start_upload(container: HTMLElement, index: number) {
  let finish!: (url: string) => void;
  vi.mocked(upload_document).mockReturnValueOnce(
    new Promise<string>((resolve) => {
      finish = resolve;
    })
  );
  pick(
    container,
    index,
    new File(["pdf"], "proof.pdf", { type: "application/pdf" })
  );
  return finish;
}

afterEach(async () => {
  vi.mocked(upload_document).mockReset();
  await cleanup();
  await reset_viewport();
});

test("path a waits for all three documents and saves their URLs with the state", async () => {
  const documents = {
    o_incorporation_state: "Texas",
    o_articles_of_incorporation: "https://docs.test/articles.pdf",
    o_good_standing_cert: "https://docs.test/cert.pdf",
  };
  let body: unknown;
  const screen = await render_step({
    reg: { ...documents, o_type: "us-npo-no-irs-letter" },
    action: async ({ request }) => {
      body = await request.json();
      return null;
    },
  });
  const next = screen.getByRole("button", { name: "Continue" });
  const finish = start_upload(screen.container, 2);
  await expect.element(next).toBeDisabled();
  finish("https://docs.test/ein.pdf");
  await next.click();
  await vi.waitFor(() =>
    expect(body).toEqual({
      update_type: "fs-details",
      ...documents,
      o_ein_letter: "https://docs.test/ein.pdf",
    })
  );
});

describe("path a documents step", () => {
  const FILED = {
    o_type: "us-npo-no-irs-letter",
    o_incorporation_state: "Texas",
    o_articles_of_incorporation: "https://docs.test/articles.pdf",
    o_good_standing_cert: "https://docs.test/cert.pdf",
    o_ein_letter: "https://docs.test/ein.pdf",
  };

  test("Continue on finished, unchanged documents moves on without saving", async () => {
    const action = vi.fn();
    const screen = await render_step({ action, reg: FILED });

    await screen.getByRole("button", { name: "Continue" }).click();

    await expect.element(screen.getByText("banking")).toBeVisible();
    expect(action).not.toHaveBeenCalled();
  });

  test("shows a refused save", async () => {
    const screen = await render_step({
      reg: { ...FILED, o_ein_letter: null },
      action: () => resp.fail(409, "This application can't be changed now."),
    });
    const next = screen.getByRole("button", { name: "Continue" });
    const finish = start_upload(screen.container, 2);
    await expect.element(next).toBeDisabled();
    finish(FILED.o_ein_letter);

    await next.click();

    await expect
      .element(screen.getByText("This application can't be changed now."))
      .toBeVisible();
  });
});

describe("path b project step", () => {
  test("a long ID can be viewed, replaced, and removed", async () => {
    const name = `passport-${"a".repeat(80)}.pdf`;
    const person = {
      ...ANSWERED.o_responsible_individuals[0],
      id_doc: `r2://private/docs/u/${name}`,
    };
    const screen = await render_step({
      reg: { ...ANSWERED, o_responsible_individuals: [person] },
    });
    await screen.getByRole("button", { name: "Edit Maria Lopez" }).click();
    const row = screen.getByRole("dialog", { name: "Edit person" });
    const view = row.getByRole("link", { name: /^View uploaded file/ });
    await expect
      .element(view)
      .toHaveAttribute(
        "href",
        `/api/docs?ref=${encodeURIComponent(person.id_doc)}`
      );
    await expect.element(view).toHaveAttribute("target", "_blank");

    const box = row.element() as HTMLElement;
    const input = box.querySelector<HTMLInputElement>("input[type=file]")!;
    const picker = vi.fn((event: Event) => event.preventDefault());
    input.addEventListener("click", picker);
    const replace = row.getByRole("button", { name: /^Replace/ });
    await replace.click();
    await vi.waitFor(() => expect(picker).toHaveBeenCalledOnce());
    const finish = start_upload(box, 0);
    await expect
      .element(row.getByRole("button", { name: /^Government ID/ }))
      .toHaveAttribute("aria-busy", "true");
    finish("https://docs.test/replaced.pdf");
    await expect.element(replace).toHaveFocus();
    await expect
      .element(view)
      .toHaveAttribute(
        "href",
        "/api/docs?ref=https%3A%2F%2Fdocs.test%2Freplaced.pdf"
      );
    await row.getByRole("button", { name: /^Remove Government ID/ }).click();
    await expect
      .element(row.getByRole("button", { name: /^Government ID/ }))
      .toHaveFocus();
    await expect.element(row.getByText("Add a file")).toBeVisible();
    await expect
      .element(row.getByText("PDF, JPG, PNG or WEBP, up to 4 MB."))
      .toBeVisible();
  });

  test("waits for a budget upload and ignores hidden summary errors", async () => {
    let body: unknown;
    const screen = await render_step({
      reg: ANSWERED,
      action: async ({ request }) => {
        body = await request.json();
        return null;
      },
    });
    const next = screen.getByRole("button", { name: "Continue" });
    await screen
      .getByLabelText("Expected budget for the next 12 months")
      .fill("2,147,483,648");
    await next.click();
    await expect
      .element(screen.getByText(/whole dollars from 1/))
      .toBeVisible();
    await screen.getByText("Upload a budget").click();
    const finish = start_upload(screen.container, 0);
    await expect.element(next).toBeDisabled();
    await expect
      .element(screen.getByRole("radio", { name: "Enter a summary" }))
      .toBeDisabled();
    finish("https://docs.test/budget.pdf");
    await next.click();
    await vi.waitFor(() =>
      expect(body).toMatchObject({
        o_budget_doc: "https://docs.test/budget.pdf",
        o_budget_amount: null,
        o_budget_costs: null,
      })
    );
  });

  test("asks for at least one person, and lists a person only once their details are complete", async () => {
    const action = vi.fn();
    const screen = await render_step({
      action,
      reg: { ...ANSWERED, o_responsible_individuals: [] },
    });
    const add = screen.getByRole("button", { name: "Add a person" });

    await screen.getByRole("button", { name: "Continue" }).click();
    await expect
      .element(screen.getByText("Add at least one person."))
      .toBeVisible();
    await expect.element(add).toHaveFocus();

    await add.click();
    const dialog = screen.getByRole("dialog", { name: "Add a person" });
    await dialog.getByLabelText("Full name").fill("Ana Cruz");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect
      .element(dialog.getByText("required", { exact: true }).first())
      .toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(add).toHaveFocus();
    await expect.element(screen.getByText("Ana Cruz")).not.toBeInTheDocument();
    expect(action).not.toHaveBeenCalled();
  });

  test("edits one person and removes another", async () => {
    const [maria] = ANSWERED.o_responsible_individuals;
    const ben = { ...maria, name: "Ben Tran", email: "ben@test.com" };
    let body: unknown;
    const screen = await render_step({
      reg: { ...ANSWERED, o_responsible_individuals: [maria, ben] },
      action: async ({ request }) => {
        body = await request.json();
        return null;
      },
    });

    await screen.getByRole("button", { name: "Edit Ben Tran" }).click();
    const dialog = screen.getByRole("dialog", { name: "Edit person" });
    await dialog.getByLabelText("Title or role").fill("Treasurer");
    await dialog.getByRole("button", { name: "Save" }).click();
    const edit = screen.getByRole("button", { name: "Edit Ben Tran" });
    await expect.element(edit).toHaveFocus();

    await screen.getByRole("button", { name: "Remove Maria Lopez" }).click();
    await expect.element(edit).toHaveFocus();
    await screen.getByText(/^The project's own legal name/).click();
    await screen.getByRole("button", { name: "Continue" }).click();
    await vi.waitFor(() =>
      expect(body).toMatchObject({
        o_responsible_individuals: [{ ...ben, role: "Treasurer" }],
      })
    );
  });

  test("keeps the account holder after a rename and asks again after that person is removed", async () => {
    const [maria] = ANSWERED.o_responsible_individuals;
    const ben = { ...maria, name: "Ben Tran", email: "ben@test.com" };
    const action = vi.fn();
    const screen = await render_step({
      action,
      reg: { ...ANSWERED, o_responsible_individuals: [maria, ben] },
    });
    const holder = screen.getByRole("combobox", { name: /Account holder/ });
    await expect.element(holder).toHaveTextContent("Maria Lopez");

    await screen.getByRole("button", { name: "Edit Maria Lopez" }).click();
    const dialog = screen.getByRole("dialog", { name: "Edit person" });
    await dialog.getByLabelText("Full name").fill("Maria Smith");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect.element(holder).toHaveTextContent("Maria Smith");

    await screen.getByRole("button", { name: "Remove Maria Smith" }).click();
    await expect.element(holder).toHaveTextContent("Select a person");
    await screen.getByRole("button", { name: "Continue" }).click();
    await expect
      .element(screen.getByText("required", { exact: true }))
      .toBeVisible();
    expect(action).not.toHaveBeenCalled();
  });

  test("saves whole dollars and keeps a personal payout when the project has the same name", async () => {
    let body: unknown;
    const action = vi.fn(async ({ request }: { request: Request }) => {
      body = await request.json();
      return null;
    });
    const screen = await render_step({
      action,
      reg: { ...ANSWERED, o_name: "Maria Lopez" },
    });
    await expect
      .element(screen.getByRole("radio", { name: /^A responsible individual/ }))
      .toBeChecked();
    await expect
      .element(screen.getByRole("combobox", { name: /Account holder/ }))
      .toHaveTextContent("Maria Lopez");

    await screen.getByText("Upload a budget").click();
    pick(
      screen.container,
      0,
      new File(["notes"], "budget.txt", { type: "text/plain" })
    );
    await expect
      .element(screen.getByText("Not an accepted file type", { exact: true }))
      .toBeVisible();
    await screen.getByText("Enter a summary").click();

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
      o_payout_holder_type: "person",
      o_payout_holder_name: "Maria Lopez",
    });
  });

  test("locks the answers while saving, then shows a refusal and keeps the payout choice", async () => {
    let answer!: (res: Response) => void;
    const bodies: unknown[] = [];
    const screen = await render_step({
      reg: ANSWERED,
      action: async ({ request }) => {
        bodies.push(await request.json());
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      },
    });
    const costs = screen.getByLabelText("Main costs");
    const next = screen.getByRole("button", { name: "Continue" });
    const holder = screen.getByRole("combobox", { name: /Account holder/ });
    const person = screen.getByRole("radio", {
      name: /^A responsible individual/,
    });
    await costs.fill("School supplies");
    await next.click();

    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    await expect
      .element(screen.getByLabelText("Expected budget for the next 12 months"))
      .toHaveAttribute("readonly");
    await expect.element(costs).toBeDisabled();
    await expect.element(person).toBeDisabled();
    await expect.element(holder).toBeDisabled();

    answer(resp.fail(409, "This application can't be changed now."));
    const refusal = screen.getByText("This application can't be changed now.");
    await expect.element(refusal).toBeVisible();
    await vi.waitFor(() =>
      expect(document.activeElement?.contains(refusal.element())).toBe(true)
    );
    expect(document.activeElement).not.toBe(document.body);
    await expect.element(person).toBeChecked();
    await expect.element(holder).toHaveTextContent("Maria Lopez");

    await next.click();
    await vi.waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[1]).toMatchObject({
      o_budget_costs: "School supplies",
      o_payout_holder_type: "person",
      o_payout_holder_name: "Maria Lopez",
    });
    answer(new Response(null, { status: 204 }));
  });

  test("Continue on finished, unchanged answers moves on without saving", async () => {
    const action = vi.fn();
    const screen = await render_step({ action, reg: ANSWERED });

    await screen.getByRole("button", { name: "Continue" }).click();

    await expect.element(screen.getByText("banking")).toBeVisible();
    expect(action).not.toHaveBeenCalled();
  });

  test("warns that a change means signing again once the agreement is signed", async () => {
    const screen = await render_step({
      reg: {
        ...ANSWERED,
        o_fsa_signed_doc_url: "https://docs.test/signed.pdf",
      },
    });

    await expect
      .element(
        screen.getByText(
          "If you change anything here, you'll need to sign the agreement again."
        )
      )
      .toBeVisible();
  });
});

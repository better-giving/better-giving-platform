import { createRoutesStub, Outlet } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page } from "vitest/browser";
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
  o_w9_doc_eid: "doc-group-1",
  o_budget_amount: 48000,
  o_budget_costs: "Rent help",
  o_payout_holder_type: "person",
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
  sessionStorage.clear();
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

describe("path b project step", () => {
  test("a long ID fits a phone and can be viewed, replaced, and removed", async () => {
    await page.viewport(375, 812);
    const name = `passport-${"a".repeat(80)}.pdf`;
    const person = {
      ...ANSWERED.o_responsible_individuals[0],
      id_doc: `r2://private/docs/u/${name}`,
    };
    const screen = await render_step({
      reg: { ...ANSWERED, o_responsible_individuals: [person] },
    });
    const row = screen.getByRole("group", { name: "Person 1" });
    const view = row.getByRole("link", { name: /^View uploaded file/ });
    await expect
      .element(view)
      .toHaveAttribute(
        "href",
        `/api/docs?ref=${encodeURIComponent(person.id_doc)}`
      );
    await expect.element(view).toHaveAttribute("target", "_blank");
    const filename = row.getByText(name, { exact: true }).first().element();
    expect(getComputedStyle(filename).textOverflow).toBe("ellipsis");
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
    const add = screen
      .getByRole("button", { name: "Add another person" })
      .element();
    expect(add.clientWidth).toBeGreaterThanOrEqual(row.element().clientWidth);
    const icons = screen.container.querySelectorAll(
      "button > svg, a > svg, [data-scope='file-upload'] .flex > svg"
    );
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) {
      expect(
        icon.getBoundingClientRect().height,
        icon.outerHTML
      ).toBeLessThanOrEqual(
        parseFloat(getComputedStyle(icon.parentElement!).fontSize)
      );
    }

    const input =
      screen.container.querySelector<HTMLInputElement>("input[type=file]")!;
    const picker = vi.fn((event: Event) => event.preventDefault());
    input.addEventListener("click", picker);
    const replace = row.getByRole("button", { name: /^Replace/ });
    await replace.click();
    await vi.waitFor(() => expect(picker).toHaveBeenCalledOnce());
    const finish = start_upload(screen.container, 0);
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
    await page.viewport(1440, 900);
    await expect.element(row.getByText("choose a file")).toBeVisible();
  });

  test("keeps the uploaded ID and budget draft across the W-9 trip", async () => {
    const reg = {
      ...ANSWERED,
      o_responsible_individuals: [
        { ...ANSWERED.o_responsible_individuals[0], id_doc: "" },
      ],
    };
    const w9_start = vi.fn(() => null);
    const screen = await render_step({
      reg: { ...reg, o_w9_doc_eid: null },
      w9_start,
    });
    await screen.getByRole("button", { name: "Add another person" }).click();
    const remove = screen.getByRole("button", { name: "Remove person 2" });
    const sign = screen.getByRole("button", { name: "Fill and sign W-9" });
    const finish = start_upload(screen.container, 0);
    await expect.element(sign).toBeDisabled();
    await expect.element(remove).toBeDisabled();
    finish("https://docs.test/id.pdf");
    await remove.click();
    await screen.getByLabelText("Main costs").fill("School supplies");
    await sign.click();
    await vi.waitFor(() => expect(w9_start).toHaveBeenCalledOnce());
    await cleanup();

    let body: unknown;
    const returned = await render_step({
      reg,
      action: async ({ request }) => {
        body = await request.json();
        return null;
      },
    });
    await expect.element(returned.getByText("W-9 signed")).toBeVisible();
    await returned.getByRole("button", { name: "Continue" }).click();
    await vi.waitFor(() =>
      expect(body).toMatchObject({
        o_responsible_individuals: [
          { name: "Maria Lopez", id_doc: "https://docs.test/id.pdf" },
        ],
        o_budget_amount: 48000,
        o_budget_costs: "School supplies",
      })
    );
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
    const finish = start_upload(screen.container, 1);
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
      .element(screen.getByRole("radio", { name: "A responsible individual" }))
      .toBeChecked();
    await expect
      .element(screen.getByRole("combobox", { name: /Account holder/ }))
      .toHaveTextContent("Maria Lopez");

    await screen.getByText("Upload a budget").click();
    pick(
      screen.container,
      1,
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

import { AskHost } from "@better-giving/ui";
import { delay, HttpResponse, http } from "msw";
import { createRoutesStub } from "react-router";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { mswWorker } from "#/setup-tests-browser";
import type {
  CreateRecipientRequest,
  Group,
  ValidationContent,
} from "#/types/bank-details";
import type { FormButtonsProps } from "../types";
import { RecipientDetailsForm } from "./recipient-details-form";

const reported = vi.hoisted(() => [] as [string, unknown][]);
vi.mock("@/errors/report", async (orig) => ({
  ...(await orig<typeof import("@/errors/report")>()),
  report_error: (e: unknown) => {
    reported.push(["error", e]);
  },
  report_degraded_null: (e: unknown) => {
    reported.push(["degraded", e]);
    return null;
  },
}));

const field = (o: Pick<Group, "key" | "name" | "example"> & Partial<Group>) =>
  ({
    type: "text",
    refreshRequirementsOnChange: false,
    required: false,
    displayFormat: null,
    minLength: null,
    maxLength: null,
    validationRegexp: null,
    validationAsync: null,
    valuesAllowed: null,
    ...o,
  }) satisfies Group;

const fields = [
  field({
    key: "accountHolderName",
    name: "Account holder",
    example: "Jane Doe",
  }),
  field({
    key: "accountType",
    name: "Account type",
    example: "",
    type: "select",
    valuesAllowed: [
      { key: "CHECKING", name: "Checking" },
      { key: "SAVINGS", name: "Savings" },
    ],
  }),
  field({ key: "sortCode", name: "Sort code", example: "40-30-20" }),
  field({ key: "accountNumber", name: "Account number", example: "12345678" }),
  field({
    key: "dateOfBirth",
    name: "Date of birth",
    example: "1990-01-31",
    type: "date",
  }),
  field({
    key: "legalType",
    name: "Recipient type",
    example: "",
    type: "radio",
    valuesAllowed: [
      { key: "PRIVATE", name: "Person" },
      { key: "BUSINESS", name: "Business" },
    ],
  }),
];

const with_fields = (overrides: Record<string, Partial<Group>>) =>
  fields.map((f) => ({ ...f, ...overrides[f.key] }));

function FormButtons({ disabled }: FormButtonsProps) {
  return (
    <button type="submit" disabled={disabled}>
      Continue
    </button>
  );
}

type Refusal = ValidationContent["errors"][number];

const not_valid = (path: string): Refusal => ({
  code: "NOT_VALID",
  path,
  message: `invalid ${path}`,
  arguments: [],
});

/** answers the create call with a 422 carrying `errors`; the delay keeps the request in flight long enough to act during it */
function refuse_with(...errors: Refusal[]) {
  mswWorker.use(
    http.post("/api/wise/v1/accounts", async () => {
      await delay(200);
      const content: ValidationContent = {
        timestamp: "2026-09-24T00:00:00Z",
        errors,
      };
      return HttpResponse.json(content, { status: 422 });
    })
  );
}

const refuse = (...paths: string[]) => refuse_with(...paths.map(not_valid));

function record_focus() {
  const focused: string[] = [];
  const on_focusin = (e: FocusEvent) => {
    const el = e.target as HTMLElement;
    focused.push(
      el.getAttribute("name") ??
        el.getAttribute("role") ??
        el.textContent ??
        el.tagName
    );
  };
  document.addEventListener("focusin", on_focusin);
  onTestFinished(() => document.removeEventListener("focusin", on_focusin));
  return {
    // outlasts anything still queued to move focus after the submit settles
    async settle() {
      await new Promise((r) => setTimeout(r, 100));
      document.removeEventListener("focusin", on_focusin);
      return focused;
    },
  };
}

/** the refusal prompt mounts at `AskHost`, and `Prompt` reads the router */
async function render_form(
  form_fields: Group[] = fields,
  form_count = 1,
  verified = false
) {
  const on_submit = vi.fn();
  const Stub = createRoutesStub([
    {
      path: "/",
      Component: () => (
        <>
          {Array.from({ length: form_count }, (_, i) => (
            <RecipientDetailsForm
              key={i}
              fields={form_fields}
              currency="GBP"
              amount={0}
              type="sort_code"
              quoteId="quote-1"
              FormButtons={FormButtons}
              onSubmit={on_submit}
              verified={verified}
            />
          ))}
          <button type="button">Elsewhere</button>
          <AskHost />
        </>
      ),
    },
  ]);
  const screen = await render(<Stub />);
  return { screen, on_submit };
}

async function fill_all(
  screen: Awaited<ReturnType<typeof render_form>>["screen"]
) {
  await screen.getByLabelText("Account holder").fill("Jane Doe");
  await screen.getByLabelText("Sort code").fill("00-00-00");
  await screen.getByLabelText("Account number").fill("00000000");
}

describe("RecipientDetailsForm", () => {
  test("a server refusal lands focus on the first field it names, without handing it back to the submit button first", async () => {
    refuse("sortCode", "accountNumber");
    const { screen, on_submit } = await render_form();
    await fill_all(screen);

    const focus = record_focus();
    await screen.getByRole("button", { name: "Continue" }).click();

    const sort_code = screen.getByLabelText("Sort code");
    await expect.element(sort_code).toHaveFocus();
    await expect.element(sort_code).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(sort_code)
      .toHaveAccessibleDescription("invalid sortCode");
    await expect
      .element(screen.getByLabelText("Account number"))
      .toHaveAccessibleDescription("invalid accountNumber");
    await expect
      .element(screen.getByLabelText("Account holder"))
      .not.toHaveAttribute("aria-describedby");

    // the click focuses the button once; a second entry is the fieldset
    // handing focus back, announced before the field takes it
    expect(await focus.settle()).toEqual(["Continue", "sortCode"]);
    await expect.element(sort_code).toHaveFocus();
    expect(on_submit).not.toHaveBeenCalled();
  });

  test("a refusal naming a select lands focus on its trigger", async () => {
    refuse("accountType");
    const { screen } = await render_form();

    const focus = record_focus();
    await screen.getByRole("button", { name: "Continue" }).click();

    const trigger = screen.getByRole("combobox", { name: "Account type" });
    await expect.element(trigger).toHaveFocus();
    await expect.element(trigger).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(trigger)
      .toHaveAccessibleDescription("invalid accountType");
    expect(screen.getByText("invalid accountType").elements()).toHaveLength(1);
    expect(await focus.settle()).toEqual(["Continue", "combobox"]);
  });

  test("a refusal naming a date field lands focus on it, described by Wise's message", async () => {
    refuse("dateOfBirth");
    const { screen } = await render_form();
    await fill_all(screen);

    await screen.getByRole("button", { name: "Continue" }).click();

    const dob = screen.getByLabelText("Date of birth");
    await expect.element(dob).toHaveFocus();
    await expect.element(dob).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(dob)
      .toHaveAccessibleDescription("invalid dateOfBirth");
    await expect
      .element(screen.getByLabelText("Sort code"))
      .not.toHaveAttribute("aria-describedby");
  });

  test("a required field left empty takes focus without handing it back to the submit button first", async () => {
    const { screen, on_submit } = await render_form(
      fields.map((f) =>
        f.key === "sortCode" || f.key === "accountNumber"
          ? { ...f, required: true }
          : f
      )
    );

    const focus = record_focus();
    await screen.getByRole("button", { name: "Continue" }).click();

    const sort_code = screen.getByLabelText("Sort code");
    await expect.element(sort_code).toHaveFocus();
    await expect.element(sort_code).toHaveAttribute("aria-invalid", "true");
    expect(await focus.settle()).toEqual(["Continue", "sortCode"]);
    await expect.element(sort_code).toHaveFocus();
    expect(on_submit).not.toHaveBeenCalled();
  });

  test("a refusal whose first path has no field on screen lands focus on the first one that does", async () => {
    refuse("iban", "accountNumber");
    const { screen } = await render_form();
    await fill_all(screen);

    const focus = record_focus();
    await screen.getByRole("button", { name: "Continue" }).click();

    const account_number = screen.getByLabelText("Account number");
    await expect.element(account_number).toHaveFocus();
    await expect
      .element(screen.getByText("invalid accountNumber"))
      .toBeVisible();
    expect(await focus.settle()).toEqual(["Continue", "accountNumber"]);
  });

  test("a refusal naming a field on screen and a path with none marks the field and shows the other message above the buttons, until the next submit", async () => {
    refuse("sortCode", "iban");
    const { screen } = await render_form();
    await fill_all(screen);

    const focus = record_focus();
    const alert = screen.getByRole("alert");
    await expect.element(alert).not.toMatchTextContent("invalid iban");
    await screen.getByRole("button", { name: "Continue" }).click();

    const sort_code = screen.getByLabelText("Sort code");
    await expect.element(sort_code).toHaveFocus();
    await expect
      .element(sort_code)
      .toHaveAccessibleDescription("invalid sortCode");
    await expect.element(alert).toMatchTextContent("invalid iban");
    await expect.element(screen.getByText("invalid iban")).toBeVisible();
    expect(await focus.settle()).toEqual(["Continue", "sortCode"]);
    expect(screen.getByRole("dialog").query()).toBeNull();

    // the same answer again, so only a clear at submit can empty the block
    refuse("sortCode", "iban");
    await screen.getByRole("button", { name: "Continue" }).click();
    await expect.element(alert).not.toMatchTextContent("invalid iban");
    await expect.element(alert).toMatchTextContent("invalid iban");
  });

  test("a refusal pairing a field's NOT_VALID with another code shows the other code's message too", async () => {
    refuse_with(not_valid("sortCode"), {
      code: "NOT_UNIQUE",
      path: "accountNumber",
      message: "This account is already registered",
      arguments: [],
    });
    const { screen } = await render_form();
    await fill_all(screen);

    await screen.getByRole("button", { name: "Continue" }).click();

    await expect
      .element(screen.getByLabelText("Sort code"))
      .toHaveAccessibleDescription("invalid sortCode");
    await expect
      .element(screen.getByRole("alert"))
      .toMatchTextContent("This account is already registered");
    await expect
      .element(screen.getByText("This account is already registered"))
      .toBeVisible();
  });

  test("a refusal naming no field on screen shows every message above the buttons, whatever its code, and the next submit goes through", async () => {
    refuse_with(not_valid("iban"), {
      code: "NOT_UNIQUE",
      path: "accountNumber",
      message: "This account is already registered",
      arguments: [],
    });
    const { screen, on_submit } = await render_form();
    await fill_all(screen);

    const focus = record_focus();
    await screen.getByRole("button", { name: "Continue" }).click();

    const alert = screen.getByRole("alert");
    await expect.element(alert).toMatchTextContent("invalid iban");
    await expect
      .element(alert)
      .toMatchTextContent("This account is already registered");
    expect(screen.getByRole("dialog").query()).toBeNull();
    const names = fields.map((f) => f.key).concat("combobox");
    expect((await focus.settle()).filter((n) => names.includes(n))).toEqual([]);
    await expect
      .element(screen.getByRole("button", { name: "Continue" }))
      .toHaveFocus();

    mswWorker.use(
      http.post("/api/wise/v1/accounts", () => HttpResponse.json({ id: 1 }))
    );
    await screen.getByRole("button", { name: "Continue" }).click();
    await vi.waitFor(() => expect(on_submit).toHaveBeenCalledOnce());
    await expect.element(alert).toBeEmptyDOMElement();
  });

  test("a refusal with no NOT_VALID shows every message above the buttons, not just the first", async () => {
    refuse_with(
      {
        code: "NOT_UNIQUE",
        path: "accountNumber",
        message: "This account is already registered",
        arguments: [],
      },
      {
        code: "INVALID_INPUT",
        path: "currency",
        message: "GBP payouts are paused for this profile",
        arguments: [],
      }
    );
    const { screen } = await render_form();
    await fill_all(screen);

    await screen.getByRole("button", { name: "Continue" }).click();

    const alert = screen.getByRole("alert");
    await expect
      .element(alert)
      .toMatchTextContent("This account is already registered");
    await expect
      .element(alert)
      .toMatchTextContent("GBP payouts are paused for this profile");
    expect(screen.getByRole("dialog").query()).toBeNull();
  });

  test("a refusal carrying no errors shows the generic prompt rather than nothing", async () => {
    refuse_with();
    const { screen } = await render_form();
    await fill_all(screen);

    await screen.getByRole("button", { name: "Continue" }).click();

    await expect
      .element(screen.getByRole("dialog"))
      .toMatchTextContent("An unexpected error occurred while validating");
    // the modal makes the page behind it inert, so the role query can't see it
    expect(screen.container.querySelector("[role='alert']")?.textContent).toBe(
      ""
    );
  });

  test("a refusal listing fields out of screen order lands focus on the one highest on screen", async () => {
    refuse("accountNumber", "sortCode");
    const { screen } = await render_form();
    await fill_all(screen);

    const focus = record_focus();
    await screen.getByRole("button", { name: "Continue" }).click();

    const sort_code = screen.getByLabelText("Sort code");
    await expect.element(sort_code).toHaveFocus();
    expect(await focus.settle()).toEqual(["Continue", "sortCode"]);
  });

  test("focus the user moved outside the form during the request stays where they put it", async () => {
    refuse("sortCode");
    const { screen } = await render_form();
    await fill_all(screen);

    const focus = record_focus();
    await screen.getByRole("button", { name: "Continue" }).click();
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    await elsewhere.click();

    await expect.element(screen.getByText("invalid sortCode")).toBeVisible();
    expect(await focus.settle()).toEqual(["Continue", "Elsewhere"]);
    await expect.element(elsewhere).toHaveFocus();
  });

  test("each field is filled through its label, and those values are what gets submitted", async () => {
    let sent: CreateRecipientRequest | undefined;
    mswWorker.use(
      http.post("/api/wise/v1/accounts", async ({ request }) => {
        sent = (await request.json()) as CreateRecipientRequest;
        return HttpResponse.json({ id: 1 });
      })
    );
    const { screen, on_submit } = await render_form();

    await screen.getByLabelText("Account holder").fill("Jane Doe");
    await screen.getByLabelText("Sort code").fill("40-30-20");
    await screen.getByLabelText("Account number").fill("12345678");
    await screen.getByLabelText("Date of birth").fill("1990-01-31");

    const trigger = screen.getByRole("combobox", { name: "Account type" });
    // the select's own label names it, with no second one beside it
    const cell = (trigger.element() as HTMLElement).closest(
      '[data-scope="select"][data-part="root"]'
    )?.parentElement;
    // hidden ones too: an empty label is hidden and still names the trigger.
    // the select's caption is a `[data-part="label"]` span, not a <label>
    const labels = [
      ...(cell?.querySelectorAll('label, [data-part="label"]') ?? []),
    ];
    expect(labels.map((l) => l.textContent)).toEqual(["Account type"]);

    await trigger.click();
    await screen.getByRole("option", { name: "Savings" }).click();
    // the input is 0x0 under its tile; the tile's label is what takes the click
    await screen
      .getByRole("radiogroup", { name: "Recipient type" })
      .getByText("Business", { exact: true })
      .click();
    await screen.getByRole("button", { name: "Continue" }).click();

    await vi.waitFor(() => expect(on_submit).toHaveBeenCalledOnce());
    expect(sent).toMatchObject({
      accountHolderName: "Jane Doe",
      details: {
        accountType: "SAVINGS",
        sortCode: "40-30-20",
        accountNumber: "12345678",
        dateOfBirth: "1990-01-31",
        legalType: "BUSINESS",
      },
    });
  });

  test("a required field keeps its marker, and submitting it empty marks it invalid", async () => {
    const { screen } = await render_form(
      fields.map((f) => ({ ...f, required: true }))
    );

    for (const f of fields) {
      const label = screen.getByText(f.name, { exact: true }).element();
      expect(getComputedStyle(label, "::after").content, f.name).toBe('" *"');
    }

    await screen.getByRole("button", { name: "Continue" }).click();

    await expect.element(screen.getByLabelText("Account holder")).toHaveFocus();
    const trigger = screen.getByRole("combobox", { name: "Account type" });
    await expect.element(trigger).toHaveAttribute("aria-invalid", "true");
    await expect.element(trigger).toHaveAttribute("aria-required", "true");
    const dob = screen.getByLabelText("Date of birth");
    await expect.element(dob).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(screen.getByLabelText("Account holder"))
      .toHaveAttribute("aria-required", "true");
    await expect.element(dob).toHaveAttribute("aria-required", "true");
    const group = screen.getByRole("radiogroup", { name: "Recipient type" });
    await expect.element(group).toHaveAttribute("aria-required", "true");
    await expect.element(group).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(group.getByRole("radio", { name: "Person" }))
      .toHaveAccessibleDescription("required");
  });

  test("a refusal naming a radio field lands focus on its first option, inside the group it names and described by Wise's message", async () => {
    refuse("legalType");
    const { screen } = await render_form();
    await fill_all(screen);

    const focus = record_focus();
    await screen.getByRole("button", { name: "Continue" }).click();

    const group = screen.getByRole("radiogroup", { name: "Recipient type" });
    const person = group.getByRole("radio", { name: "Person" });
    await expect.element(person).toHaveFocus();
    await expect.element(group).toHaveAttribute("aria-invalid", "true");
    await expect.element(group).not.toHaveAttribute("aria-required");
    for (const radio of group.getByRole("radio").all()) {
      await expect
        .element(radio)
        .toHaveAccessibleDescription("invalid legalType");
    }
    expect(screen.getByText("invalid legalType").elements()).toHaveLength(1);
    expect(await focus.settle()).toEqual(["Continue", "legalType"]);
  });

  test("two radio fields sharing an option key each check their own option", async () => {
    const { screen } = await render_form([
      ...fields,
      field({
        key: "accountUse",
        name: "Account use",
        example: "",
        type: "radio",
        valuesAllowed: [
          { key: "PRIVATE", name: "Personal account" },
          { key: "BUSINESS", name: "Company account" },
        ],
      }),
    ]);

    const recipient = screen.getByRole("radiogroup", {
      name: "Recipient type",
    });
    const use = screen.getByRole("radiogroup", { name: "Account use" });
    await use.getByText("Company account", { exact: true }).click();

    await expect
      .element(use.getByRole("radio", { name: "Company account" }))
      .toBeChecked();
    await expect
      .element(recipient.getByRole("radio", { name: "Business" }))
      .not.toBeChecked();
  });

  test("two forms on one page share no element id, and each option label checks its own form's radio", async () => {
    const { screen } = await render_form(fields, 2);

    const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);

    const groups = screen
      .getByRole("radiogroup", { name: "Recipient type" })
      .all();
    expect(groups).toHaveLength(2);
    await groups[1].getByText("Business", { exact: true }).click();
    await expect
      .element(groups[1].getByRole("radio", { name: "Business" }))
      .toBeChecked();
    await expect
      .element(groups[0].getByRole("radio", { name: "Business" }))
      .not.toBeChecked();
  });

  test("a pattern refusal suggests the field's example, and a field with no example says the format is invalid", async () => {
    const { screen } = await render_form(
      with_fields({
        sortCode: { validationRegexp: "^\\d{2}-\\d{2}-\\d{2}$" },
        dateOfBirth: {
          example: "",
          validationRegexp: "^\\d{4}-\\d{2}-\\d{2}$",
        },
      })
    );
    await fill_all(screen);
    await screen.getByLabelText("Sort code").fill("403020");
    await screen.getByLabelText("Date of birth").fill("31/01/1990");

    await screen.getByRole("button", { name: "Continue" }).click();

    await expect
      .element(screen.getByLabelText("Sort code"))
      .toHaveAccessibleDescription("invalid, e.g. 40-30-20");
    await expect
      .element(screen.getByLabelText("Date of birth"))
      .toHaveAccessibleDescription("invalid format");
  });

  test("a check Wise refuses on its own endpoint suggests the field's example", async () => {
    mswWorker.use(
      http.get(
        "/api/wise/v1/validators/sort-code",
        () => new HttpResponse(null, { status: 400 })
      )
    );
    const { screen } = await render_form(
      with_fields({
        sortCode: {
          validationAsync: {
            url: "https://api.wise.com/v1/validators/sort-code",
            params: [
              { key: "sortCode", parameterName: "sortCode", required: true },
            ],
          },
        },
      })
    );
    await fill_all(screen);

    await screen.getByRole("button", { name: "Continue" }).click();

    await expect
      .element(screen.getByLabelText("Sort code"))
      .toHaveAccessibleDescription("invalid, e.g. 40-30-20");
  });

  test.each([429, 502])(
    "an upstream %i on an async validator asks the user to try again later instead of blaming the input",
    async (status) => {
      mswWorker.use(
        http.get("/api/wise/v1/validators/sort-code", () =>
          HttpResponse.json(
            { status, message: "Upstream service error" },
            { status }
          )
        )
      );
      const { screen } = await render_form(
        with_fields({
          sortCode: {
            validationAsync: {
              url: "https://api.wise.com/v1/validators/sort-code",
              params: [
                { key: "sortCode", parameterName: "sortCode", required: true },
              ],
            },
          },
        })
      );
      await fill_all(screen);

      await screen.getByRole("button", { name: "Continue" }).click();

      await expect
        .element(screen.getByLabelText("Sort code"))
        .toHaveAccessibleDescription(
          "Couldn't validate this field. Try again later."
        );
    }
  );

  test("a requirements refresh the visitor's connection drops is reported as degraded, not left to reject", async () => {
    reported.length = 0;
    mswWorker.use(
      http.post("/api/wise/v1/quotes/:quoteId/account-requirements", () =>
        HttpResponse.error()
      )
    );
    const { screen } = await render_form(
      with_fields({ sortCode: { refreshRequirementsOnChange: true } })
    );

    await screen.getByLabelText("Sort code").fill("40-30-20");
    await screen.getByRole("button", { name: "Elsewhere" }).click();

    await expect
      .poll(() => reported.map(([level]) => level))
      .toEqual(["degraded"]);
    expect(reported[0][1]).toBeInstanceOf(TypeError);
  });

  test("a requirements refresh whose connection drops mid-body is reported as degraded, and the form keeps its fields", async () => {
    reported.length = 0;
    mswWorker.use(
      http.post(
        "/api/wise/v1/quotes/:quoteId/account-requirements",
        () =>
          new HttpResponse(
            new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode('[{"type":"sort_'));
                c.error(new TypeError("network error"));
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
      )
    );
    const { screen } = await render_form(
      with_fields({ sortCode: { refreshRequirementsOnChange: true } })
    );

    await screen.getByLabelText("Sort code").fill("40-30-20");
    await screen.getByRole("button", { name: "Elsewhere" }).click();

    await expect
      .poll(() => reported.map(([level]) => level))
      .toEqual(["degraded"]);
    expect(reported[0][1]).toBeInstanceOf(TypeError);
    await expect
      .element(screen.getByLabelText("Sort code"))
      .toHaveValue("40-30-20");
    await expect
      .element(screen.getByLabelText("Account number"))
      .toBeInTheDocument();
  });

  test("verified bank statement dropzone rejects PDFs larger than 4 MB", async () => {
    const uploads = vi.fn();
    mswWorker.use(
      http.post("/api/file-upload", () => {
        uploads();
        return HttpResponse.json({ url: "https://blob.test/statement.pdf" });
      })
    );
    const { screen } = await render_form(fields, 1, true);
    const input = screen.container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const oversized = new File([new Uint8Array(4 * 1e6 + 1)], "statement.pdf", {
      type: "application/pdf",
    });

    await userEvent.upload(input, oversized);

    await expect
      .element(
        screen.getByText("statement.pdf is just over the 4 MB limit.", {
          exact: true,
        })
      )
      .toBeInTheDocument();
    expect(uploads).not.toHaveBeenCalled();
  });

  test("a missing bank statement takes focus and reads as required", async () => {
    const { screen, on_submit } = await render_form(fields, 1, true);
    await fill_all(screen);

    await screen.getByRole("button", { name: "Continue" }).click();

    const box = screen.getByRole("button", { name: /^Bank statement/ });
    await expect.element(box).toHaveFocus();
    await expect.element(box).toHaveAccessibleDescription(/^required/);
    expect(on_submit).not.toHaveBeenCalled();
  });

  test("Continue waits for the bank statement's upload, then hands the stored file on", async () => {
    const url = "https://private.example/docs/u/statement-0123456789abcdef.pdf";
    let arrive!: () => void;
    const upload = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    mswWorker.use(
      http.post("/api/file-upload", async () => {
        await upload;
        return HttpResponse.json({ url });
      }),
      http.post("/api/wise/v1/accounts", () => HttpResponse.json({ id: 1 }))
    );
    const { screen, on_submit } = await render_form(fields, 1, true);
    await fill_all(screen);
    const next = screen.getByRole("button", { name: "Continue" });

    await userEvent.upload(
      screen.container.querySelector("input[type='file']")!,
      new File(["%PDF"], "statement.pdf", { type: "application/pdf" })
    );
    await expect
      .element(screen.getByRole("button", { name: "Cancel" }))
      .toBeVisible();
    await expect.element(next).toBeDisabled();
    arrive();
    await expect.element(next).toBeEnabled();
    await next.click();

    await vi.waitFor(() =>
      expect(on_submit).toHaveBeenCalledExactlyOnceWith({ id: 1 }, url)
    );
  });
});

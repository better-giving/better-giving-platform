import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { describe_lead_form } from "#/__tests__/fixtures/lead-form-contract";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import type { ILeadValues } from "@/reg/lead";
import { EligibilityForm, type IEligibilityErrors } from "./eligibility-form";
import { Hero } from "./hero";

interface Opts {
  errors?: IEligibilityErrors;
  values?: ILeadValues;
  signed_in_as?: string;
  pending?: boolean;
  action?: (fd: FormData) => void;
}

/** the action echoes every posted name; this page leaves o_ein empty */
const posted = (over: Partial<ILeadValues> = {}): ILeadValues => ({
  o_name: "Yamba Loves Uganda",
  o_ein: "",
  o_hq_country: "Uganda",
  o_registration_number: "1234567",
  email: "hello@yamba.org",
  ...over,
});

function stub(opts: Opts = {}) {
  return createRoutesStub([
    {
      path: "/",
      Component: () => (
        <EligibilityForm
          errors={opts.errors}
          values={opts.values}
          signed_in_as={opts.signed_in_as}
          pending={opts.pending}
        />
      ),
      action: async ({ request }) => {
        opts.action?.(await request.formData());
        return null;
      },
      HydrateFallback: () => null,
    },
  ]);
}

const mount = (opts: Opts = {}) => {
  const Stub = stub(opts);
  return render(<Stub initialEntries={["/"]} />);
};

describe("EligibilityForm", () => {
  test("an org-name error outranks the later ones for focus", async () => {
    const screen = await mount({
      errors: { o_name: "Required", email: "Enter a valid email" },
    });

    await expect
      .element(screen.getByLabelText(/organization name/i))
      .toHaveFocus();
  });

  test("empty required fields block the submit", async () => {
    const action = vi.fn();
    const screen = await mount({ action });

    await screen.getByRole("button", { name: "Unlock U.S. donors" }).click();

    expect(action).not.toHaveBeenCalled();
    expect(
      screen.getByLabelText(/organization name/i).element()
    ).toHaveAttribute("required");
  });

  test("posts the picked country plus the hidden org type, honeypot empty", async () => {
    const action = vi.fn();
    const screen = await mount({ action });

    await screen
      .getByLabelText(/organization name/i)
      .fill("Yamba Loves Uganda");
    await screen
      .getByRole("combobox", { name: /country of registration/i })
      .fill("Ugan");
    await screen.getByRole("option", { name: /Uganda/ }).click();
    await screen.getByLabelText(/registration number/i).fill("1234567");
    await screen.getByLabelText(/work email/i).fill("hello@yamba.org");

    await screen.getByRole("button", { name: "Unlock U.S. donors" }).click();

    await vi.waitFor(() => expect(action).toHaveBeenCalled());
    const fd = action.mock.calls[0]![0] as FormData;
    expect(fd.get("o_name")).toBe("Yamba Loves Uganda");
    expect(fd.get("o_hq_country")).toBe("Uganda");
    expect(fd.get("o_registration_number")).toBe("1234567");
    expect(fd.get("email")).toBe("hello@yamba.org");
    expect(fd.get("o_type")).toBe("other");
    expect(fd.get("middle_name")).toBe("");
  });

  test("a failed submit repopulates the registration number and country", async () => {
    const screen = await mount({
      values: posted(),
      errors: { email: "That domain doesn't resolve" },
    });

    await expect
      .element(screen.getByLabelText(/registration number/i))
      .toHaveValue("1234567");
    // the combobox is the field most able to lose a selection silently: it is
    // controlled, so nothing in the markup carries it back on its own
    await expect
      .element(
        screen.getByRole("combobox", { name: /country of registration/i })
      )
      .toHaveValue("Uganda");
  });

  test("the repopulated country is what posts, untouched", async () => {
    const action = vi.fn();
    const screen = await mount({
      values: posted(),
      errors: { email: "That domain doesn't resolve" },
      action,
    });

    await screen.getByLabelText(/work email/i).fill("hello@yamba.org");
    await screen.getByRole("button", { name: "Unlock U.S. donors" }).click();

    await vi.waitFor(() => expect(action).toHaveBeenCalled());
    expect((action.mock.calls[0]![0] as FormData).get("o_hq_country")).toBe(
      "Uganda"
    );
  });

  test("the session-mismatch notice offers the signed-in account", async () => {
    const screen = await mount({
      signed_in_as: "jane@acme.org",
      errors: {},
    });

    await expect
      .element(
        screen.getByRole("link", { name: /continue with this account/i })
      )
      .toBeVisible();
  });
});

describe("Hero CTA link to EligibilityForm", () => {
  afterEach(async () => {
    await cleanup();
    await reset_viewport();
    window.history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search
    );
    window.scrollTo(0, 0);
  });

  test("focuses the Organization name input and replaces the hash without adding a history entry", async () => {
    await page.viewport(1440, 900);
    const Stub = createRoutesStub([{ path: "/", Component: () => <Hero /> }]);
    const screen = await render(<Stub />);
    const entries = window.history.length;

    await screen.getByRole("link", { name: "Unlock U.S. donors" }).click();

    const name_input = screen.getByLabelText(/organization name/i);
    await expect.element(name_input).toHaveFocus();
    expect(name_input.element().hasAttribute("tabindex")).toBe(false);
    expect(window.location.hash).toBe("#o_name");
    expect(window.history.length).toBe(entries);
  });
});

describe_lead_form(EligibilityForm, {
  name_label: /organization name/i,
  submit_label: /unlock u.s. donors/i,
  email_label: /work email/i,
  values: posted(),
  errors: {
    o_hq_country: "Select a country",
    o_registration_number: "Required",
    email: "Enter a valid email",
  } satisfies IEligibilityErrors,
  first_marked: (screen) =>
    screen.getByRole("combobox", { name: /country of registration/i }),
});

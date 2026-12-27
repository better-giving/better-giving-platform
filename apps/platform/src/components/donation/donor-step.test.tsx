import { describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { donor_address_fv_init, donor_fv_blank } from "@/donations/schema";
import { donation_recipient_init, type Init } from "./types";

const don_set_mock = vi.hoisted(() => vi.fn());
const don_mock = vi.hoisted(() => ({ value: {} as Init }));
vi.mock("./context", () => ({
  use_donation: vi
    .fn()
    .mockImplementation(() => ({ don: don_mock.value, don_set: don_set_mock })),
}));

import { DonorStep } from "./donor-step";

const base_init: Init = {
  base_url: "",
  source: "bg-marketplace",
  config: null,
  recipient: donation_recipient_init(),
  mode: "live",
};

describe("DonorStep: address not required", () => {
  test("submits without address fields", async () => {
    don_mock.value = {
      ...base_init,
      recipient: donation_recipient_init({ donor_address_required: false }),
    };
    const on_change = vi.fn();

    const screen = await render(
      <DonorStep
        value={{
          ...donor_fv_blank,
          email: "john@doe.com",
          first_name: "John",
          last_name: "Doe",
        }}
        on_back={vi.fn()}
        on_change={on_change}
      />
    );

    // address fields not rendered
    await expect
      .element(screen.getByLabelText(/street/i))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByLabelText(/city/i))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByLabelText(/zip code/i))
      .not.toBeInTheDocument();

    await screen.getByRole("button", { name: /continue/i }).click();
    await vi.waitFor(() => expect(on_change).toHaveBeenCalledOnce());
    expect(on_change.mock.calls[0][0].address).toBeUndefined();
  });
});

describe("DonorStep: address required", () => {
  test("shows validation errors, then submits after filling address", async () => {
    don_mock.value = {
      ...base_init,
      recipient: donation_recipient_init({ donor_address_required: true }),
    };
    const on_change = vi.fn();

    const screen = await render(
      <DonorStep
        value={{
          ...donor_fv_blank,
          email: "john@doe.com",
          first_name: "John",
          last_name: "Doe",
          address: donor_address_fv_init,
        }}
        on_back={vi.fn()}
        on_change={on_change}
      />
    );

    // address fields rendered
    await expect.element(screen.getByLabelText(/street/i)).toBeVisible();
    await expect.element(screen.getByLabelText(/city/i)).toBeVisible();
    await expect.element(screen.getByLabelText(/zip code/i)).toBeVisible();

    // submit with empty address — validation errors
    await screen.getByRole("button", { name: /continue/i }).click();
    expect(on_change).not.toHaveBeenCalled();
    await expect
      .element(screen.getByLabelText(/street/i))
      .toHaveAccessibleDescription("required");
    await expect
      .element(screen.getByRole("combobox", { name: /country/i }))
      .toHaveAccessibleDescription("required");

    // fill address fields
    await screen.getByLabelText(/street/i).fill("123 Main St");
    await screen.getByLabelText(/city/i).fill("New York");
    await screen.getByLabelText(/zip code/i).fill("10001");

    // select country via combobox
    await screen.getByRole("combobox", { name: /country/i }).clear();
    await screen.getByRole("combobox", { name: /country/i }).fill("Canada");
    await screen.getByRole("option", { name: /canada/i }).click();

    await screen.getByRole("button", { name: /continue/i }).click();
    await vi.waitFor(() => expect(on_change).toHaveBeenCalledOnce());
    expect(on_change.mock.calls[0][0].address).toEqual({
      street: "123 Main St",
      city: "New York",
      state: "",
      zip_code: "10001",
      country: "Canada",
    });
  });
});

describe("DonorStep: employer field", () => {
  test("asks for an employer, stays optional, and submits what was typed", async () => {
    don_mock.value = {
      ...base_init,
      recipient: donation_recipient_init({ donor_address_required: false }),
    };
    const on_change = vi.fn();

    const screen = await render(
      <DonorStep
        value={{
          ...donor_fv_blank,
          email: "john@doe.com",
          first_name: "John",
          last_name: "Doe",
        }}
        on_back={vi.fn()}
        on_change={on_change}
      />
    );

    // label, hint and placeholder must agree that this asks for an employer —
    // a hint under a field still labelled "your company" is what produced the
    // nonprofits and personal names in the prod data
    const employer = screen.getByLabelText(/your employer/i);
    await expect.element(employer).toBeVisible();
    await expect
      .element(employer)
      .toHaveAttribute("placeholder", "e.g. Microsoft");
    await expect
      .element(screen.getByText(/many employers match their employees/i))
      .toBeVisible();

    // nothing here may assert an outcome — only verified employers can get a
    // determination, so a pre-checkout claim would be false for most donors
    await expect
      .element(
        screen.getByText(/your gift will be|will be doubled|we'll match/i)
      )
      .not.toBeInTheDocument();

    await employer.fill("Microsoft");
    await screen.getByRole("button", { name: /continue/i }).click();
    await vi.waitFor(() => expect(on_change).toHaveBeenCalledOnce());
    expect(on_change.mock.calls[0][0].company_name).toBe("Microsoft");
  });

  test("submits with the employer left blank", async () => {
    don_mock.value = {
      ...base_init,
      recipient: donation_recipient_init({ donor_address_required: false }),
    };
    const on_change = vi.fn();

    const screen = await render(
      <DonorStep
        value={{
          ...donor_fv_blank,
          email: "john@doe.com",
          first_name: "John",
          last_name: "Doe",
        }}
        on_back={vi.fn()}
        on_change={on_change}
      />
    );

    await screen.getByRole("button", { name: /continue/i }).click();
    await vi.waitFor(() => expect(on_change).toHaveBeenCalledOnce());
    expect(on_change.mock.calls[0][0].company_name).toBeFalsy();
  });
});

describe("DonorStep: in-flight submission", () => {
  test("a second press before validation resolves does not fire a second submit", async () => {
    don_mock.value = {
      ...base_init,
      recipient: donation_recipient_init({ donor_address_required: false }),
    };
    // synchronous and returning nothing — the shape `current-step` actually
    // passes, a setter that swaps the step. the submission is still async
    // because the resolver spans a tick, and that tick is the whole window a
    // second press has to land in.
    const on_change = vi.fn();

    const screen = await render(
      <DonorStep
        value={{
          ...donor_fv_blank,
          email: "john@doe.com",
          first_name: "John",
          last_name: "Doe",
        }}
        on_back={vi.fn()}
        on_change={on_change}
      />
    );

    const cont = screen.getByRole("button", { name: "Continue" });
    const btn = cont.element();
    // native dispatches, not driven clicks: playwright waits for a control to
    // be enabled, and being unpressable is what is under test. the yield
    // between them is the browser's own doing — every user press is its own
    // task, so react has always flushed the disable before the next one
    // arrives. two in a single task would beat the guard and no pointer can
    // produce that.
    (btn as HTMLElement).click();
    // the second press has to land inside the submission, which is exactly the
    // window the button is disabled for
    await expect.element(cont).toBeDisabled();
    (btn as HTMLElement).click();

    // no spinner and no label change — pressing Continue swaps the whole
    // screen, so the only observable the guard has is the call count
    await vi.waitFor(() => expect(on_change).toHaveBeenCalledOnce());
    // re-enabled means the submission finished; a leaked second one would have
    // landed before it
    await expect.element(cont).toBeEnabled();
    expect(on_change).toHaveBeenCalledOnce();
  });
});

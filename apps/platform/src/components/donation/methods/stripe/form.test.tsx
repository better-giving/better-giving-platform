import { HttpResponse, http } from "msw";
import { type ReactNode, useEffect } from "react";
import { createRoutesStub, href } from "react-router";
import { SWRConfig } from "swr";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { mock_usd } from "#/services/api/mock";
import { mswWorker } from "#/setup-tests-browser";
import {
  donation_recipient_init,
  type Init,
  type StripeDonationDetails,
} from "../../types";
import { Form } from "./form";

const don_set_mock = vi.hoisted(() => vi.fn());
const don_mock = vi.hoisted(() => ({ value: {} }));
// a rail that reports itself unavailable on every mount — an adblocked sdk
// fails identically each time it's retried. the buttons below drive the
// one-shot cases; these flags drive the persistent one.
const rails = vi.hoisted(() => ({
  pp_out: false,
  pp_shown: false,
  sx_out: false,
  sx_shown: false,
}));
// mock express buttons — express checkout calls validate() on every click (reject-based),
// paypal uses overlay gate (is_partial-based). each carries its testid as text:
// the suite runs with the stylesheet applied, and preflight collapses an empty
// button to 0×0, which playwright refuses to click as "not visible".
vi.mock("../paypal", () => ({
  Paypal: (props: any) => {
    // a rail reports itself unavailable once per mount, not once per render
    useEffect(() => {
      if (rails.pp_out) props.on_unavailable?.("paypal is out");
      if (rails.pp_shown) props.on_shown?.();
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- mount-only by design
    }, []);
    return (
      <div data-testid="paypal-mock" data-paid={props.paid ? "" : undefined}>
        {props.is_partial && (
          <button
            type="button"
            data-testid="paypal-gate"
            onClick={() => props.validate()}
          >
            paypal-gate
          </button>
        )}
        {/* the rail's own failure classification, driven from the test */}
        <button
          type="button"
          data-testid="paypal-unavailable"
          onClick={() => props.on_unavailable?.("paypal is out")}
        >
          paypal-unavailable
        </button>
        <button
          type="button"
          data-testid="paypal-error"
          onClick={() => props.on_error(<p>paypal died mid-payment</p>)}
        >
          paypal-error
        </button>
        {/* its own donation, with its own receipt — the point of keeping these
            separate from the express rail's below. */}
        <button
          type="button"
          data-testid="paypal-paid"
          onClick={() =>
            props.on_paid?.({
              url: "https://better.giving/donations/ord_pp",
              is_custom: false,
            })
          }
        >
          paypal-paid
        </button>
        <button
          type="button"
          data-testid="paypal-stuck"
          onClick={() =>
            props.on_stuck?.({
              url: "https://better.giving/donations/ord_pp",
              is_custom: false,
            })
          }
        >
          paypal-stuck
        </button>
        {/* the real rail's order on a capture paypal leaves unknown: the lock
            first, then the prompt telling the donor not to pay again */}
        <button
          type="button"
          data-testid="paypal-unconfirmed"
          onClick={() => {
            props.on_unconfirmed?.();
            props.on_error(
              "We couldn't confirm your payment yet. Please don't pay again. Check your email for a receipt from PayPal, or contact us."
            );
          }}
        >
          paypal-unconfirmed
        </button>
      </div>
    );
  },
}));
vi.mock("./express-checkout", () => ({
  ExpressCheckout: (props: any) => {
    // a rail reports itself unavailable once per mount, not once per render
    useEffect(() => {
      if (rails.sx_out) props.on_unavailable?.("express is out");
      if (rails.sx_shown) props.on_shown?.();
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- mount-only by design
    }, []);
    return (
      // `paid` is what the real rail reads at its click gate to refuse a
      // second payment; surfaced here so a test can see the refusal without
      // reaching into stripe's own element.
      <div
        data-testid="express-mock"
        data-classes={props.classes ?? ""}
        data-paid={props.paid ? "" : undefined}
      >
        <button
          type="button"
          data-testid="express-checkout-btn"
          onClick={() => props.validate()}
        >
          express-checkout-btn
        </button>
        <button
          type="button"
          data-testid="express-shown"
          onClick={() => props.on_shown?.()}
        >
          express-shown
        </button>
        <button
          type="button"
          data-testid="express-unavailable"
          onClick={() => props.on_unavailable?.("express is out")}
        >
          express-unavailable
        </button>
        <button
          type="button"
          data-testid="express-error"
          onClick={() => props.on_error("your card was declined")}
        >
          express-error
        </button>
        {/* the charge landing and the trip to the receipt failing are two
            separate moments in the real rail, in this order — the gap between
            them is up to nine seconds long. */}
        <button
          type="button"
          data-testid="express-paid"
          onClick={() =>
            props.on_paid?.({
              url: "https://better.giving/donations/ord_1",
              is_custom: false,
            })
          }
        >
          express-paid
        </button>
        <button
          type="button"
          data-testid="express-stuck"
          onClick={() => {
            const dest = {
              url: "https://better.giving/donations/ord_1",
              is_custom: false,
            };
            props.on_paid?.(dest);
            props.on_stuck?.(dest);
          }}
        >
          express-stuck
        </button>
        <button
          type="button"
          data-testid="express-stuck-custom"
          onClick={() => {
            const dest = {
              url: "https://npo.org/thanks?donation_id=ord_1&donor_name=Ada",
              is_custom: true,
            };
            props.on_paid?.(dest);
            props.on_stuck?.(dest);
          }}
        >
          express-stuck-custom
        </button>
      </div>
    );
  },
}));
vi.mock("../../context", () => ({
  use_donation: vi
    .fn()
    .mockImplementation(() => ({ don: don_mock.value, don_set: don_set_mock })),
}));

describe("Stripe form: initial load", () => {
  afterAll(() => {
    vi.restoreAllMocks();
  });

  test("initial form state: no persisted details", async () => {
    const init: Init = {
      base_url: "",
      source: "bg-marketplace",
      config: null,
      recipient: donation_recipient_init(),
      mode: "live",
    };
    don_mock.value = init;

    const screen = await render(<Form step="form" type="stripe" />);

    // frequency selector defaults to one-time
    await expect
      .element(screen.getByRole("radio", { name: /give once/i }))
      .toBeChecked();
    await expect
      .element(screen.getByRole("radio", { name: /give monthly/i }))
      .not.toBeChecked();

    // currency selector loads at the beginning with USD default
    await expect.element(screen.getByRole("combobox")).toHaveValue("USD");
    await expect
      .element(screen.getByPlaceholder(/enter amount/i))
      .toHaveValue("");

    //fee coverage disabled by default
    await expect
      .element(
        screen.getByRole("checkbox", {
          name: /cover 3rd party processing fees/i,
        })
      )
      .not.toBeChecked();

    // incrementers shown since currency loads at the beginning
    await vi.waitFor(() =>
      expect(
        screen.container.querySelectorAll('[data-testid="incrementer"]').length
      ).toBe(4)
    );
  });

  test("currencies that fail to load still offer USD", async () => {
    const init: Init = {
      base_url: "",
      source: "bg-marketplace",
      config: null,
      recipient: donation_recipient_init(),
      mode: "live",
    };
    don_mock.value = init;
    mswWorker.use(
      http.get(href("/api/currencies"), () =>
        HttpResponse.text("Too many requests", { status: 429 })
      )
    );

    // a selection is always kept in the list, so a persisted non-USD one is
    // what shows whether USD is offered beside it
    const fv: StripeDonationDetails = {
      amount: "100",
      currency: { code: "EUR", rate: 0.92, min: 0.92 },
      frequency: "one-time",
      cover_processing_fee: false,
      tip: "",
      tip_format: "none",
    };

    // fresh cache: an earlier test's cached currencies would skip the request
    const screen = await render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <Form fv={fv} step="form" type="stripe" />
      </SWRConfig>
    );

    await expect.element(screen.getByRole("combobox")).toHaveValue("EUR");
    // via ark's trigger: it sits over the input and would intercept a click there
    await screen.getByRole("button", { name: "Toggle suggestions" }).click();
    await expect
      .element(screen.getByRole("option", { name: "USD" }))
      .toBeVisible();

    // the fallback is the way forward, so the donor can still continue
    await screen.getByRole("option", { name: "USD" }).click();
    await expect.element(screen.getByRole("combobox")).toHaveValue("USD");
    await screen.getByPlaceholder(/enter amount/i).fill("10");
    const cont = screen.getByRole("button", { name: /continue/i });
    await expect.element(cont).toBeEnabled();
    await cont.click();
    await vi.waitFor(() => expect(don_set_mock).toHaveBeenCalledOnce());
    don_set_mock.mockReset();
  });

  test("currencies that fail to load are not re-requested", async () => {
    const init: Init = {
      base_url: "",
      source: "bg-marketplace",
      config: null,
      recipient: donation_recipient_init(),
      mode: "live",
    };
    don_mock.value = init;
    // a retry re-asks an endpoint that is already refusing
    let calls = 0;
    mswWorker.use(
      http.get(href("/api/currencies"), () => {
        calls++;
        return HttpResponse.text("Too many requests", { status: 429 });
      })
    );

    // fast retry interval so a retry, if one were allowed, lands in the test
    await render(
      <SWRConfig
        value={{
          provider: () => new Map(),
          errorRetryInterval: 10,
          dedupingInterval: 0,
        }}
      >
        <Form step="form" type="stripe" />
      </SWRConfig>
    );

    await vi.waitFor(() => expect(calls).toBe(1));
    await new Promise((r) => setTimeout(r, 300));
    expect(calls).toBe(1);
  });

  test("persisted details rehydrate the currency and the fee toggle", async () => {
    const init: Init = {
      base_url: "",
      source: "bg-marketplace",
      config: null,
      recipient: donation_recipient_init(),
      mode: "live",
      user: { email: "john@doe.com", first_name: "John", last_name: "Doe" },
    };
    don_mock.value = init;

    const fv: StripeDonationDetails = {
      amount: "100",
      currency: mock_usd,
      frequency: "one-time",
      cover_processing_fee: true,
      tip: "",
      tip_format: "20",
    };

    const screen = await render(<Form fv={fv} type="stripe" step="form" />);

    await expect
      .element(screen.getByRole("combobox"))
      .toHaveValue(fv.currency.code);

    await expect
      .element(
        screen.getByRole("checkbox", {
          name: /cover 3rd party processing fees/i,
        })
      )
      .toBeChecked();

    // incrementers shown since currency loads at the beginning
    await vi.waitFor(() =>
      expect(
        screen.container.querySelectorAll('[data-testid="incrementer"]').length
      ).toBe(4)
    );
  });

  test("user corrects error and submits", async () => {
    const init: Init = {
      base_url: "",
      source: "bg-marketplace",
      config: null,
      recipient: donation_recipient_init(),
      mode: "live",
    };
    don_mock.value = init;

    const screen = await render(<Form type="stripe" step="form" />);

    //submit empty form
    await screen.getByRole("button", { name: /continue/i }).click();

    //amount input required and focused
    await expect
      .element(screen.getByText(/please enter an amount/i))
      .toBeVisible();
    await vi.waitFor(() =>
      expect(screen.getByPlaceholder(/enter amount/i).element()).toBe(
        document.activeElement
      )
    );

    //inputs amount below minimum
    await screen.getByPlaceholder(/enter amount/i).fill("0.5");
    await screen.getByRole("button", { name: /continue/i }).click();

    //shows minimum validation error
    await expect.element(screen.getByText(/minimum of/i)).toBeVisible();

    //user now inputs amount greater than minimum
    await screen.getByPlaceholder(/enter amount/i).clear();
    await screen.getByPlaceholder(/enter amount/i).fill("2");
    await expect
      .element(screen.getByText(/minimum of/i))
      .not.toBeInTheDocument();

    //user submits form and moves to donor step
    await screen.getByRole("button", { name: /continue/i }).click();

    //form submitted successfully, navigates to donor step
    await vi.waitFor(() => expect(don_set_mock).toHaveBeenCalledOnce());
    don_set_mock.mockReset();
  });

  test("clicking express checkout with empty amount shows validation error and focuses amount", async () => {
    const init: Init = {
      base_url: "",
      source: "bg-marketplace",
      config: null,
      recipient: donation_recipient_init(),
      mode: "live",
    };
    don_mock.value = init;

    const screen = await render(<Form step="form" type="stripe" />);

    await screen.getByTestId("express-checkout-btn").click();

    // validation error shown
    await expect
      .element(screen.getByText(/please enter an amount/i))
      .toBeVisible();

    // amount input focused
    await vi.waitFor(() =>
      expect(screen.getByPlaceholder(/enter amount/i).element()).toBe(
        document.activeElement
      )
    );
  });

  test("clicking paypal gate with empty amount shows validation error and focuses amount", async () => {
    const init: Init = {
      base_url: "",
      source: "bg-marketplace",
      config: null,
      recipient: donation_recipient_init(),
      mode: "live",
    };
    don_mock.value = init;

    const screen = await render(<Form step="form" type="stripe" />);

    await expect.element(screen.getByTestId("paypal-gate")).toBeInTheDocument();

    await screen.getByTestId("paypal-gate").click();

    await expect
      .element(screen.getByText(/please enter an amount/i))
      .toBeVisible();

    await vi.waitFor(() =>
      expect(screen.getByPlaceholder(/enter amount/i).element()).toBe(
        document.activeElement
      )
    );
  });

  test("user changes currency to EUR, sync filter narrows options, value persists", async () => {
    const init: Init = {
      base_url: "",
      source: "bg-marketplace",
      config: null,
      recipient: donation_recipient_init(),
      mode: "live",
    };
    don_mock.value = init;

    const screen = await render(<Form type="stripe" step="form" />);

    // currency loads USD by default
    await expect.element(screen.getByRole("combobox")).toHaveValue("USD");

    // open currency selector — all 3 currencies visible

    // via ark's trigger: it sits over the input and would intercept a click there

    await screen.getByRole("button", { name: "Toggle suggestions" }).click();
    await expect
      .element(screen.getByRole("option", { name: "EUR" }))
      .toBeVisible();

    // type "EU" → the seam's client-side filter narrows to EUR, and the
    // selected USD is rehydrated alongside it: a selection the query drops has
    // no label left for the input to fall back to (`internal/use-collection`)
    await screen.getByRole("combobox").fill("EU");
    await expect
      .element(screen.getByRole("option", { name: "EUR" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("option", { name: "USD" }))
      .toBeVisible();

    // select EUR → input syncs to itemToStringLabel
    await screen.getByRole("option", { name: "EUR" }).click();
    await expect.element(screen.getByRole("combobox")).toHaveValue("EUR");

    // fill amount, submit, assert form fires with EUR currency
    await screen.getByPlaceholder(/enter amount/i).fill("10");
    await screen.getByRole("button", { name: /continue/i }).click();

    await vi.waitFor(() => expect(don_set_mock).toHaveBeenCalledOnce());
    don_set_mock.mockReset();
  });

  test("clicking a tip percent radio does not trigger amount-input focus styling", async () => {
    const init: Init = {
      base_url: "",
      source: "bg-marketplace",
      config: null,
      recipient: donation_recipient_init(),
      mode: "live",
    };
    don_mock.value = init;

    const screen = await render(<Form type="stripe" step="form" />);

    // baseline: no tip percent preselected on load
    await expect
      .element(screen.getByRole("radio", { name: /15%/i }))
      .not.toBeChecked();

    // click a different percent via its label text — focus goes to the
    // radio's hidden input, NOT to a text/number input that would highlight
    // the row's bottom border.
    await screen.getByText("20%").click();
    await expect
      .element(screen.getByRole("radio", { name: /20%/i }))
      .toBeChecked();

    // active element must be a radio input (not text/number)
    const active = document.activeElement as HTMLInputElement | null;
    expect(active?.tagName).toBe("INPUT");
    expect(active?.type).toBe("radio");
  });

  test("user selects frequency and submits", async () => {
    const init: Init = {
      base_url: "",
      source: "bg-marketplace",
      config: null,
      recipient: donation_recipient_init(),
      mode: "live",
    };
    don_mock.value = init;

    const screen = await render(<Form type="stripe" step="form" />);

    // verify frequency defaults to one-time
    await expect
      .element(screen.getByRole("radio", { name: /give once/i }))
      .toBeChecked();
    await expect
      .element(screen.getByRole("radio", { name: /give monthly/i }))
      .not.toBeChecked();

    // user fills in amount
    await screen.getByPlaceholder(/enter amount/i).fill("50");

    // user submits form and moves to donor step
    await screen.getByRole("button", { name: /continue/i }).click();

    //form submitted successfully, navigates to donor step
    await vi.waitFor(() => expect(don_set_mock).toHaveBeenCalledOnce());
    don_set_mock.mockReset();
  });
});

// <Prompt> reaches for useNavigate, so anything that surfaces one needs a router
const stb = (node: ReactNode) =>
  createRoutesStub([
    { path: "/", Component: () => node, HydrateFallback: () => null },
  ]);

const init = (over?: Partial<Init>): Init => ({
  base_url: "",
  source: "bg-marketplace",
  config: null,
  recipient: donation_recipient_init(),
  mode: "live",
  ...over,
});

// the donor can still work the form: nothing is inerted or hidden behind a
// modal, and a submit still reaches don_set.
const assert_form_live = async (
  screen: Awaited<ReturnType<typeof render>>
): Promise<void> => {
  expect(screen.getByRole("dialog").query()).toBeNull();
  const cont = screen.getByRole("button", { name: /continue with card/i });
  await expect.element(cont).toBeVisible();
  const el = cont.element();
  expect(el.closest("[inert]")).toBeNull();
  expect(el.closest('[aria-hidden="true"]')).toBeNull();

  await screen.getByPlaceholder(/enter amount/i).fill("25");
  await cont.click();
  await vi.waitFor(() => expect(don_set_mock).toHaveBeenCalledOnce());
  don_set_mock.mockReset();
};

describe("Stripe form: preferred currency", () => {
  const php = { code: "PHP", rate: 56.5, min: 113 };

  afterEach(() => {
    don_set_mock.mockReset();
  });

  test("a peso amount already on the form is not treated as dollars", async () => {
    don_mock.value = init();
    mswWorker.use(
      http.get(href("/api/currencies"), () =>
        HttpResponse.json({
          pref: php,
          all: [{ code: "USD", rate: 1, min: 2 }, php],
        })
      )
    );
    const fv: StripeDonationDetails = {
      amount: "500",
      currency: php,
      frequency: "one-time",
      cover_processing_fee: false,
      tip: "",
      tip_format: "none",
    };
    const screen = await render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <Form fv={fv} type="stripe" step="form" />
      </SWRConfig>
    );

    await expect.element(screen.getByRole("combobox")).toHaveValue("PHP");
    await expect
      .element(screen.getByPlaceholder(/enter amount/i))
      .toHaveValue("500");

    await screen.getByRole("button", { name: /continue/i }).click();
    await vi.waitFor(() => expect(don_set_mock).toHaveBeenCalledOnce());
    const next = don_set_mock.mock.calls[0][0]({ method: "stripe" });
    expect(next.stripe.fv.amount).toBe("500");
    expect(next.stripe.fv.currency.code).toBe("PHP");
  });

  test("500 pesos typed after PHP is showing stays 500 pesos", async () => {
    don_mock.value = init();
    mswWorker.use(
      http.get(href("/api/currencies"), () =>
        HttpResponse.json({
          pref: php,
          all: [{ code: "USD", rate: 1, min: 2 }, php],
        })
      )
    );
    const screen = await render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <Form type="stripe" step="form" />
      </SWRConfig>
    );

    await expect.element(screen.getByRole("combobox")).toHaveValue("PHP");
    await screen.getByPlaceholder(/enter amount/i).fill("500");
    await expect
      .element(screen.getByPlaceholder(/enter amount/i))
      .toHaveValue("500");
    await screen.getByRole("button", { name: /continue/i }).click();
    await vi.waitFor(() => expect(don_set_mock).toHaveBeenCalledOnce());
    const next = don_set_mock.mock.calls[0][0]({ method: "stripe" });
    expect(next.stripe.fv.amount).toBe("500");
    expect(next.stripe.fv.currency.code).toBe("PHP");
  });
});

describe("Stripe form: an express rail that can't be offered", () => {
  afterEach(() => {
    rails.pp_out = false;
    rails.pp_shown = false;
    rails.sx_out = false;
    rails.sx_shown = false;
    don_set_mock.mockReset();
  });

  test("a hide_unavailable_express mount drops the block and prompts nothing", async () => {
    don_mock.value = init({ hide_unavailable_express: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await expect.element(screen.getByTestId("express-mock")).toBeVisible();
    await screen.getByTestId("express-unavailable").click();

    await expect
      .element(screen.getByTestId("express-mock"))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByText("express is out"))
      .not.toBeInTheDocument();
    // the rest of the form is untouched — the absence above isn't a blank panel
    await expect
      .element(screen.getByRole("button", { name: /continue with card/i }))
      .toBeVisible();
    expect(screen.getByRole("dialog").query()).toBeNull();
  });

  test("a mount without the flag says why in place of the block, not in a modal", async () => {
    don_mock.value = init();
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("express-unavailable").click();

    // the message lands where the block was...
    await expect.element(screen.getByText("express is out")).toBeVisible();
    await expect
      .element(screen.getByTestId("express-mock"))
      .not.toBeInTheDocument();
    // ...and the donor can carry on
    await assert_form_live(screen);
  });

  test("a failure that repeats on every mount notices once, with nothing to dismiss", async () => {
    // the defect this guards against: a modal unmounted the rail, closing it
    // remounted the rail, the rail failed the same way and re-prompted — on
    // /donate/:id the donor could never reach the other tabs.
    rails.sx_out = true;
    don_mock.value = init();
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await expect.element(screen.getByText("express is out")).toBeVisible();
    await expect
      .element(screen.getByTestId("express-mock"))
      .not.toBeInTheDocument();
    // settles there — no modal on this mount or any remount it would cause
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(screen.getByText("express is out")).toBeVisible();
    await assert_form_live(screen);
  });

  test("an in-flight payment error prompts even on a mount that degrades quietly", async () => {
    don_mock.value = init({ hide_unavailable_express: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("express-error").click();

    await expect
      .element(screen.getByText("your card was declined"))
      .toBeVisible();
    // a real modal, not a line of text the donor can scroll past: the donor
    // authorized a payment in the wallet sheet and it died — they must be told
    await expect.element(screen.getByRole("dialog")).toBeVisible();
  });

  test("an in-flight error leaves the wallet element standing", async () => {
    // the defect this guards against: the prompt unmounted <ExpressCheckout> — and
    // its <Elements> wrapper — while the donor's wallet sheet was still open,
    // so the sheet had nothing left to talk to.
    don_mock.value = init({ hide_unavailable_express: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("express-error").click();

    await expect.element(screen.getByRole("dialog")).toBeVisible();
    await expect
      .element(screen.getByTestId("express-mock"))
      .toBeInTheDocument();
  });

  test("a wallet payment that lands nowhere is told as a success, not a failure", async () => {
    don_mock.value = init({ hide_unavailable_express: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("express-stuck").click();

    const dialog = screen.getByRole("dialog");
    await expect.element(dialog).toMatchTextContent(/donation went through/i);
    const link = screen.getByRole("link", { name: /receipt/i });
    await expect
      .element(link)
      .toHaveAttribute("href", "https://better.giving/donations/ord_1");
    // our own receipt is same-origin and loads right here
    expect(link.element().getAttribute("target")).toBeNull();

    // and every way to pay again is down: the donation already went through.
    // (queried off the DOM, not by role — the open dialog hides everything
    // behind it from the accessibility tree)
    const submit = screen.container.querySelector<HTMLButtonElement>(
      'button[type="submit"]'
    );
    expect(submit?.textContent).toMatch(/continue with card/i);
    expect(submit?.disabled).toBe(true);
    // the rails are refused, not removed: unmounting one whose sheet may still
    // be closing is the failure this flow exists to avoid, so each keeps its
    // own click gate shut instead.
    expect(
      screen.container.querySelector("[data-testid=express-mock][data-paid]")
    ).not.toBeNull();
    expect(
      screen.container.querySelector("[data-testid=paypal-mock][data-paid]")
    ).not.toBeNull();
  });

  test("the way to the receipt outlives the modal the donor closes", async () => {
    // the prompt is dismissable, and everything behind it is shut for good.
    // closing it can't be what leaves the donor with a dead form and no
    // reason for it — or with no way back to the receipt.
    don_mock.value = init({ hide_unavailable_express: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("express-stuck").click();
    await screen.getByRole("button", { name: /^done$/i }).click();

    await vi.waitFor(() =>
      expect(screen.getByRole("dialog").query()).toBeNull()
    );
    await expect
      .element(screen.getByText(/donation went through/i))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: /receipt/i }))
      .toHaveAttribute("href", "https://better.giving/donations/ord_1");
  });

  test("every rail is shut the moment the charge lands, not when the trip to the receipt is given up on", async () => {
    // the gap between the two is up to nine seconds of a form that looks
    // exactly like one nothing happened on — the donor reaches for the button
    // again precisely here.
    don_mock.value = init({ hide_unavailable_express: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("express-paid").click();

    await vi.waitFor(() => {
      expect(
        screen.container.querySelector("[data-testid=express-mock][data-paid]")
      ).not.toBeNull();
      expect(
        screen.container.querySelector("[data-testid=paypal-mock][data-paid]")
      ).not.toBeNull();
    });
    await expect
      .element(screen.getByRole("button", { name: /continue with card/i }))
      .toBeDisabled();

    // and nothing is worded as a failure yet: the browser may still be on its
    // way to the receipt.
    expect(screen.getByText(/couldn't open your receipt/i).query()).toBeNull();
    expect(screen.getByRole("status").first().element().textContent).toBe("");
  });

  test("a paypal capture nobody can confirm shuts every rail and says so on the form", async () => {
    // paypal may still move the money, so a second payment could charge twice.
    // the prompt saying so can be dismissed; the lock and the notice can't.
    don_mock.value = init({ hide_unavailable_express: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    // the region is in place before anything is written into it, so the
    // notice arrives as a change a screen reader announces. first(): the
    // form's Fieldset appends its own "Submitting…" status after its children
    const region = screen.getByRole("status").first();
    await expect.element(region).toBeInTheDocument();
    expect(region.element().textContent).toBe("");

    await screen.getByTestId("paypal-unconfirmed").click();
    await screen.getByRole("button", { name: /^ok$/i }).click();
    await vi.waitFor(() =>
      expect(screen.getByRole("dialog").query()).toBeNull()
    );

    await expect
      .element(screen.getByRole("status").first())
      .toHaveTextContent(
        "We couldn't confirm your payment yet. Please don't pay again. Check your email for a receipt, or contact us."
      );
    await expect
      .element(screen.getByRole("button", { name: /continue with card/i }))
      .toBeDisabled();
    expect(
      screen.container.querySelector("[data-testid=express-mock][data-paid]")
    ).not.toBeNull();
    expect(
      screen.container.querySelector("[data-testid=paypal-mock][data-paid]")
    ).not.toBeNull();
    // unconfirmed is not paid: there is no receipt to send the donor to
    expect(screen.getByRole("link", { name: /receipt/i }).query()).toBeNull();
  });

  test("the way out points at the donation that needs it, not at whichever charge landed last", async () => {
    // the click gate only refuses to *open* a rail, so a session the donor
    // already had open when the first charge landed still completes. two
    // donations, and only one of them lost its way to the receipt.
    don_mock.value = init({ hide_unavailable_express: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    // paypal lands first and is the one that never reaches its receipt...
    await screen.getByTestId("paypal-paid").click();
    // ...while the wallet session, opened before that, lands after it
    await screen.getByTestId("express-paid").click();
    await screen.getByTestId("paypal-stuck").click();

    await screen.getByRole("button", { name: /^done$/i }).click();
    await vi.waitFor(() =>
      expect(screen.getByRole("dialog").query()).toBeNull()
    );

    await expect
      .element(screen.getByRole("link", { name: /receipt/i }))
      .toHaveAttribute("href", "https://better.giving/donations/ord_pp");
  });

  test("a merchant's own confirmation page is offered in a new tab", async () => {
    // theirs may answer X-Frame-Options: DENY, and an error document in the
    // embed would take this very message down with it
    don_mock.value = init({ hide_unavailable_express: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("express-stuck-custom").click();

    await expect
      .element(screen.getByRole("dialog"))
      .toMatchTextContent(/couldn't open the next page automatically/i);
    const link = screen.getByRole("link", { name: /^continue to npo\.org$/i });
    await expect
      .element(link)
      .toHaveAttribute(
        "href",
        "https://npo.org/thanks?donation_id=ord_1&donor_name=Ada"
      );
    await expect.element(link).toHaveAttribute("target", "_blank");
    await expect.element(link).toHaveAttribute("rel", "noopener");
  });

  test("an in-flight paypal error leaves its rail standing too", async () => {
    // same defect as the wallet element's: the prompt unmounted the block,
    // and paypal's live session went with it while the donor's approval
    // popup was still open.
    don_mock.value = init({ hide_unavailable_express: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("paypal-error").click();

    await expect.element(screen.getByRole("dialog")).toBeVisible();
    await expect.element(screen.getByTestId("paypal-mock")).toBeInTheDocument();
  });

  test("an in-flight paypal error prompts on the mount that shows notices too", async () => {
    don_mock.value = init();
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("paypal-error").click();

    await expect
      .element(screen.getByText("paypal died mid-payment"))
      .toBeVisible();
    await expect.element(screen.getByRole("dialog")).toBeVisible();
  });

  test("re-offers the block when the donor changes the flow shape", async () => {
    don_mock.value = init({ hide_unavailable_express: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("express-unavailable").click();
    await expect
      .element(screen.getByTestId("express-mock"))
      .not.toBeInTheDocument();

    // monthly is a different flow shape — what's ineligible for one-time may
    // be fine here, so the rail gets another chance rather than staying hidden
    // the ark radio input sits offscreen behind its label — click it natively
    (
      screen
        .getByRole("radio", { name: /give monthly/i })
        .element() as HTMLElement
    ).click();
    await expect
      .element(screen.getByRole("radio", { name: /give monthly/i }))
      .toBeChecked();
    await expect.element(screen.getByTestId("express-mock")).toBeVisible();
  });

  test("a currency change clears the notice and re-offers the block", async () => {
    don_mock.value = init();
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("express-unavailable").click();
    await expect.element(screen.getByText("express is out")).toBeVisible();

    await screen.getByRole("button", { name: "Toggle suggestions" }).click();
    await screen.getByRole("option", { name: "EUR" }).click();
    await expect.element(screen.getByRole("combobox")).toHaveValue("EUR");

    await expect
      .element(screen.getByText("express is out"))
      .not.toBeInTheDocument();
    await expect.element(screen.getByTestId("express-mock")).toBeVisible();
  });
});

describe("Stripe form: the two express rails degrade independently", () => {
  afterEach(() => {
    rails.pp_out = false;
    rails.sx_out = false;
  });

  const hide = init({ hide_unavailable_express: true });

  test("stripe going quiet leaves paypal's block up", async () => {
    don_mock.value = hide;
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("express-unavailable").click();

    await expect
      .element(screen.getByTestId("express-mock"))
      .not.toBeInTheDocument();
    await expect.element(screen.getByTestId("paypal-mock")).toBeVisible();
  });

  test("paypal going quiet leaves stripe's block up", async () => {
    don_mock.value = hide;
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("paypal-unavailable").click();

    await expect
      .element(screen.getByTestId("paypal-mock"))
      .not.toBeInTheDocument();
    await expect.element(screen.getByTestId("express-mock")).toBeVisible();
  });

  test("stripe's notice leaves paypal's block up", async () => {
    don_mock.value = init();
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("express-unavailable").click();

    await expect.element(screen.getByText("express is out")).toBeVisible();
    await expect.element(screen.getByTestId("paypal-mock")).toBeVisible();
    await expect
      .element(screen.getByText("paypal is out"))
      .not.toBeInTheDocument();
  });

  test("paypal's notice leaves stripe's block up", async () => {
    don_mock.value = init();
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    await screen.getByTestId("paypal-unavailable").click();

    await expect.element(screen.getByText("paypal is out")).toBeVisible();
    await expect.element(screen.getByTestId("express-mock")).toBeVisible();
    await expect
      .element(screen.getByText("express is out"))
      .not.toBeInTheDocument();
  });
});

describe("Stripe form: wallets under the card button", () => {
  afterEach(() => {
    rails.pp_out = false;
    rails.pp_shown = false;
    rails.sx_out = false;
    rails.sx_shown = false;
  });

  test("the default mount keeps the wallets above the button", async () => {
    don_mock.value = init();
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    const btn = screen
      .getByRole("button", { name: /continue with card/i })
      .element();
    const express = screen.getByTestId("express-mock").element();
    expect(
      express.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.toBe(0);
    expect(screen.getByTestId("wallet-group").query()).toBeNull();
    expect(document.querySelector("[data-pin]")).toBeNull();
    expect(express.getAttribute("data-classes")).toContain("mt-4");
    expect(btn.className).toContain("mt-auto");
  });

  test("a wallets_below mount holds the group shut, divider included", async () => {
    don_mock.value = init({ wallets_below: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    const group = screen.getByTestId("wallet-group").element();
    const btn = screen
      .getByRole("button", { name: /continue with card/i })
      .element();
    expect(
      btn.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.toBe(0);
    expect(group.className).toContain("h-0");
    expect(group.className).toContain("-mt-2");
    expect(group.className).toContain("overflow-hidden");
    expect(group.className).toContain("opacity-0");
    expect(group.className).not.toContain("transition-opacity");
    expect(btn.className).not.toContain("mt-auto");
    expect(
      screen.getByTestId("express-mock").element().getAttribute("data-classes")
    ).not.toContain("mt-4");
    const divider = group.querySelector("p");
    expect(divider?.textContent).toBe("or");
    expect(divider?.className).toContain("my-4");
    expect(divider?.className).toContain("text-xs");
    expect(divider?.className).toContain("text-gray-11");
    expect(group.querySelector(".gap-2")).not.toBeNull();
    expect(document.querySelector("[data-pin]")).toBeNull();
  });

  test("the group fades open once a wallet draws, without animating height", async () => {
    rails.sx_shown = true;
    don_mock.value = init({ wallets_below: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    const group = screen.getByTestId("wallet-group");
    await vi.waitFor(() =>
      expect(group.element().className).toContain("opacity-100")
    );
    const cls = group.element().className;
    expect(cls).not.toContain("h-0");
    expect(cls).not.toContain("overflow-hidden");
    expect(cls).toContain("-mt-2");
    expect(cls).toContain("transition-opacity");
    // house default is --duration-fast (150ms); a spelled duration is drift.
    expect(cls).not.toMatch(/\bduration-/);
    expect(cls).not.toContain("transition-all");
  });

  test("a load failure stays in the shut group and does not move the button", async () => {
    rails.sx_out = true;
    don_mock.value = init({ wallets_below: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    const group = screen.getByTestId("wallet-group").element();
    await vi.waitFor(() =>
      expect(group.textContent).toContain("express is out")
    );
    expect(group.className).toContain("h-0");
    const stack = group.querySelector(".gap-1");
    expect(stack?.className).toContain("mt-4");
    expect(stack?.className).toContain("gap-1");
    expect(
      screen
        .getByRole("button", { name: /continue with card/i })
        .element()
        .compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.toBe(0);
    expect(document.querySelector("[data-pin]")).toBeNull();
  });

  test("a pin mount sticks the card button, then or, then the wallets", async () => {
    rails.sx_shown = true;
    don_mock.value = init({ wallets_below: true, pin: true });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    const pin = document.querySelector("[data-pin]");
    expect(pin).not.toBeNull();
    const btn = screen
      .getByRole("button", { name: /continue with card/i })
      .element();
    expect(pin?.contains(btn)).toBe(true);
    await vi.waitFor(() => {
      const group = document.querySelector("[data-testid=wallet-group]");
      expect(group?.className).not.toContain("h-0");
    });
    const group = document.querySelector("[data-testid=wallet-group]");
    const or = group?.querySelector("p");
    const express = group?.querySelector("[data-testid=express-mock]");
    const paypal = group?.querySelector("[data-testid=paypal-mock]");
    expect(or?.textContent).toBe("or");
    expect(
      btn.compareDocumentPosition(or!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.toBe(0);
    expect(
      or!.compareDocumentPosition(express!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.toBe(0);
    expect(
      express!.compareDocumentPosition(paypal!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.toBe(0);
    expect(group?.className).not.toContain("-mt-2");
    expect(btn.className).not.toContain("mt-auto");
  });

  test("monthly to annual keeps a drawn paypal button open", async () => {
    // stripe is out, so only paypal calls on_shown, and the mock does that
    // once per mount. the real rail's effect is the same: monthly and annual
    // are both recurring, so it does not run again.
    rails.pp_shown = true;
    rails.sx_out = true;
    don_mock.value = init({
      wallets_below: true,
      config: {
        id: null,
        success_redirect: undefined,
        freq_opts: ["monthly", "annual"],
        prefill_frequency: "monthly",
      },
    });
    const Stub = stb(<Form step="form" type="stripe" />);
    const screen = await render(<Stub />);

    const group = screen.getByTestId("wallet-group");
    await vi.waitFor(() =>
      expect(group.element().className).toContain("opacity-100")
    );

    (
      screen
        .getByRole("radio", { name: /give annually/i })
        .element() as HTMLElement
    ).click();
    await expect
      .element(screen.getByRole("radio", { name: /give annually/i }))
      .toBeChecked();

    expect(group.element().className).toContain("opacity-100");
    expect(group.element().className).not.toContain("h-0");
    expect(screen.getByTestId("paypal-mock").query()).not.toBeNull();
  });
});

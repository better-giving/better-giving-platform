import { useEffect } from "react";
import { safeParse } from "valibot";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { campaign_checkout } from "#/__tests__/fixtures/campaign-checkout";
import { donor_fv_blank, intent as intent_schema } from "@/donations/schema";
import { Context } from "../../../context";
import { donation_recipient_init, type TDonation } from "../../../types";
import { stb } from "../../__tests__/test-data";
import { ExpressCheckout } from ".";

// the global mock (src/__tests__/mocks/payment.tsx) stubs the express element
// out entirely, so none of its events can fire there. this file replaces that
// stub with one that emits them: `loaderror` for the pre-interaction failure,
// and a click that drives onConfirm for the in-flight one.
//
// what this file proves: our handlers are wired to the right element events,
// `on_unavailable ?? on_error` resolves the way it's documented, and none of
// the four on_confirm failures leak onto `on_unavailable`. what it does NOT
// prove: that stripe really emits `loaderror` for an adblocked element, or
// that any of this survives a real <Elements> — both are stripe's behavior,
// stubbed out here.
const billing_init = () => ({
  email: "john@doe.com",
  name: "John Doe",
  address: {
    line1: "1 Main St",
    line2: "",
    city: "Springfield",
    state: "IL",
    country: "US",
    postal_code: "62701",
  },
});
const el = vi.hoisted(() => ({
  load_error: false,
  ready_calls: 0,
  // undefined: the element is ready and no wallet can show.
  methods: {
    amazonPay: false,
    applePay: true,
    googlePay: false,
    link: false,
    paypal: false,
    klarna: false,
  } as
    | {
        amazonPay: boolean;
        applePay: boolean;
        googlePay: boolean;
        link: boolean;
        paypal: boolean;
        klarna: boolean;
      }
    | undefined,
  error: { message: "element iframe blocked" } as Record<string, unknown>,
  billing: {
    email: "john@doe.com",
    name: "John Doe",
    address: {
      line1: "1 Main St",
      line2: "",
      city: "Springfield",
      state: "IL",
      country: "US",
      postal_code: "62701",
    },
  } as Record<string, unknown>,
}));
// the wallet sheet's own failure channel. every bail-out after the donor has
// authorized owes it a call — without one the sheet spins until the donor
// force-closes it and never learns the donation didn't happen.
const payment_failed_mock = vi.hoisted(() => vi.fn());
// leaving for the thank-you page is one shared helper with its own tests
// (../../../common/redirect.test.ts)
const redirect_mock = vi.hoisted(() => vi.fn());
vi.mock("../../../common/redirect", () => ({
  use_donation_redirect: () => redirect_mock,
}));
const reported = vi.hoisted(() => [] as [string, unknown, unknown][]);
vi.mock("@/errors/report", async (orig) => ({
  ...(await orig<typeof import("@/errors/report")>()),
  report_error: (e: unknown, ctx?: unknown) => {
    reported.push(["error", e, ctx]);
  },
  report_degraded: (e: unknown, ctx?: unknown) => {
    reported.push(["degraded", e, ctx]);
  },
}));
const stripe = vi.hoisted(() => ({ value: null as any }));
const elements = vi.hoisted(() => ({ value: null as any }));

// stripe.js itself loads here, so the mount reaches the element. the blocked
// -script case can't share this file: common/stripe.ts calls loadStripe once
// at module scope, and a module registry is per test file (see
// stripe-js-blocked.test.tsx).
vi.mock("@stripe/stripe-js", () => ({
  loadStripe: () => Promise.resolve({} as any),
}));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: any) => children,
  ExpressCheckoutElement: ({ onLoadError, onConfirm, onReady }: any) => {
    // mount-only: `onLoadError` is an inline arrow, so keeping it in the deps
    // would re-fire the handler on every re-render and quietly turn the
    // `toHaveBeenCalledOnce()` assertions below into "called at least once".
    useEffect(() => {
      if (el.load_error) {
        onLoadError({ elementType: "expressCheckout", error: el.error });
        return;
      }
      onReady?.({
        elementType: "expressCheckout",
        availablePaymentMethods: el.methods,
      });
      el.ready_calls += 1;
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- mount-only by design, per the note above
    }, []);
    // the label gives preflight a box to click; empty, the button is 0x0
    return (
      <button
        type="button"
        data-testid="express-btn"
        onClick={() =>
          onConfirm({
            expressPaymentType: "apple_pay",
            paymentFailed: payment_failed_mock,
            billingDetails: el.billing,
          })
        }
      >
        express-btn
      </button>
    );
  },
  useStripe: () => stripe.value,
  useElements: () => elements.value,
}));

const load_failed =
  "Express checkout failed to load. Please try another payment method.";

// every mount here carries the flag — it's the mount that degrades quietly, so
// anything that still reaches on_error proves it isn't over-swallowing.
const init = (): TDonation => ({
  base_url: "https://test.example.com",
  source: "bg-marketplace",
  mode: "live",
  recipient: donation_recipient_init({ hide_bg_tip: true }),
  donor: donor_fv_blank,
  config: null,
  method: "stripe",
  hide_unavailable_express: true,
});

const express = {
  frequency: "one-time" as const,
  currency: "usd",
  total_usd: 25,
  total_atomic: 2500,
  total: 25,
  base: 25,
  tip: 0,
  fee_allowance: 0,
  items: [{ name: "Donation", amount_atomic: 2500 }],
  is_partial: false,
};

const mount = (
  handlers: {
    on_error: (msg: string) => void;
    on_unavailable?: (msg: string) => void;
    on_shown?: () => void;
  },
  overrides?: Partial<TDonation>
) =>
  stb(
    <Context {...init()} {...overrides}>
      <ExpressCheckout {...express} validate={async () => true} {...handlers} />
    </Context>
  );

describe("stripe express: an element that reports a load error", () => {
  const og_error = console.error;
  beforeAll(() => {
    console.error = vi.fn();
    return () => {
      console.error = og_error;
    };
  });
  afterEach(() => {
    el.load_error = false;
    el.ready_calls = 0;
    el.methods = {
      amazonPay: false,
      applePay: true,
      googlePay: false,
      link: false,
      paypal: false,
      klarna: false,
    };
    el.error = { message: "element iframe blocked" };
    reported.length = 0;
    vi.restoreAllMocks();
  });

  test("is reported as unavailable, not as a payment error", async () => {
    el.load_error = true;
    const on_error = vi.fn();
    const on_unavailable = vi.fn();
    const Stub = mount({ on_error, on_unavailable });
    await render(<Stub />);

    await vi.waitFor(() => expect(on_unavailable).toHaveBeenCalledOnce());
    expect(on_unavailable).toHaveBeenCalledWith(load_failed);
    expect(on_error).not.toHaveBeenCalled();
  });

  test("a donor who can't reach stripe is not an application defect", async () => {
    // stripe's own error type for it. nothing in this repo is broken, and these
    // outnumber real defects enough to bury them if they page the same way
    el.load_error = true;
    el.error = { type: "api_connection_error", message: "network" };
    const Stub = mount({ on_error: vi.fn(), on_unavailable: vi.fn() });
    await render(<Stub />);

    await vi.waitFor(() => expect(reported).toHaveLength(1));
    expect(reported[0]![0]).toBe("degraded");
  });

  test("a donor stripe won't serve where they are is not an application defect", async () => {
    // a bare 403 at load is stripe declining the browser's region (production
    // has it on donors in sanctioned countries), not our account or request
    el.load_error = true;
    el.error = {
      type: "invalid_request_error",
      status: 403,
      message: "We're sorry, but we're unable to serve your request.",
    };
    const Stub = mount({ on_error: vi.fn(), on_unavailable: vi.fn() });
    await render(<Stub />);

    await vi.waitFor(() => expect(reported).toHaveLength(1));
    expect(reported[0]![0]).toBe("degraded");
  });

  test.each([
    { status: 400, code: "amount_too_small" },
    { status: 403, code: "api_key_expired" },
  ])(
    "a request stripe rejects with a code stays a defect ($status $code)",
    async ({ status, code }) => {
      // the code is stripe naming what was wrong with what we sent — ours to fix
      el.load_error = true;
      el.error = { type: "invalid_request_error", status, code, message: "x" };
      const Stub = mount({ on_error: vi.fn(), on_unavailable: vi.fn() });
      await render(<Stub />);

      await vi.waitFor(() => expect(reported).toHaveLength(1));
      expect(reported[0]![0]).toBe("error");
    }
  );

  test("anything else stays a defect — an amount stripe rejects lands here too", async () => {
    el.load_error = true;
    el.error = { type: "validation_error", message: "Amount must be at least" };
    const Stub = mount({ on_error: vi.fn(), on_unavailable: vi.fn() });
    await render(<Stub />);

    await vi.waitFor(() => expect(reported).toHaveLength(1));
    expect(reported[0]![0]).toBe("error");
  });

  test("one stripe error reports the same way in every donor language", async () => {
    // stripe localises `message` to the donor's browser, and the tracker
    // groups on the reported message — so the localised text can't be it,
    // and rides along as context instead
    const reported_for = async (message: string) => {
      el.load_error = true;
      el.error = { type: "api_connection_error", message };
      const Stub = mount({ on_error: vi.fn(), on_unavailable: vi.fn() });
      const screen = await render(<Stub />);
      await vi.waitFor(() => expect(reported).toHaveLength(1));
      const [, e, ctx] = reported.pop()!;
      await screen.unmount();
      expect(ctx).toMatchObject({ stripe_error: { message } });
      return e;
    };
    const en = await reported_for("We are experiencing issues connecting");
    const zh = await reported_for("连接我们的支付服务商时出现了问题");

    expect(en).toBeInstanceOf(Error);
    expect((en as Error).message).toBe((zh as Error).message);
    expect((en as Error).message).toContain("api_connection_error");
    expect((en as Error).message).not.toContain("We are experiencing");
  });

  test("still surfaces through on_error when the caller doesn't handle it", async () => {
    el.load_error = true;
    const on_error = vi.fn();
    const Stub = mount({ on_error });
    await render(<Stub />);

    await vi.waitFor(() => expect(on_error).toHaveBeenCalledOnce());
    expect(on_error).toHaveBeenCalledWith(load_failed);
  });
});

describe("stripe express: wallet availability", () => {
  afterEach(() => {
    el.load_error = false;
    el.ready_calls = 0;
    el.methods = {
      amazonPay: false,
      applePay: true,
      googlePay: false,
      link: false,
      paypal: false,
      klarna: false,
    };
  });

  test("a ready element with no payment method stays quiet and does not count as shown", async () => {
    el.methods = undefined;
    const on_unavailable = vi.fn();
    const on_error = vi.fn();
    const on_shown = vi.fn();
    const Stub = mount({ on_error, on_unavailable, on_shown });
    await render(<Stub />);

    await vi.waitFor(() => expect(el.ready_calls).toBe(1));
    expect(on_unavailable).not.toHaveBeenCalled();
    expect(on_error).not.toHaveBeenCalled();
    expect(on_shown).not.toHaveBeenCalled();
  });

  test("a ready wallet counts as shown", async () => {
    const on_shown = vi.fn();
    const Stub = mount({ on_error: vi.fn(), on_shown });
    await render(<Stub />);
    await vi.waitFor(() => expect(on_shown).toHaveBeenCalledOnce());
  });
});

describe("stripe express: a payment that dies mid-flight", () => {
  const og_error = console.error;
  beforeAll(() => {
    console.error = vi.fn();
    return () => {
      console.error = og_error;
    };
  });
  afterEach(() => {
    stripe.value = null;
    elements.value = null;
    el.billing = billing_init();
    reported.length = 0;
    payment_failed_mock.mockReset();
    redirect_mock.mockReset();
    vi.restoreAllMocks();
  });

  test("is an error even on a mount that degrades quietly", async () => {
    elements.value = { submit: async () => ({}) };
    stripe.value = {
      confirmPayment: async () => ({
        error: { message: "Your card was declined." },
      }),
    };
    // the intent POST the confirm fires — the donor is already past the wallet
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ order_id: "ord_1", client_secret: "cs_1" })
    );

    const on_error = vi.fn();
    const on_unavailable = vi.fn();
    const Stub = mount({ on_error, on_unavailable });
    const screen = await render(<Stub />);

    await screen.getByTestId("express-btn").click();

    await vi.waitFor(() => expect(on_error).toHaveBeenCalledOnce());
    expect(on_error).toHaveBeenCalledWith("Your card was declined.");
    expect(on_unavailable).not.toHaveBeenCalled();
  });

  test("a failed intent is an error too, not an unavailable block", async () => {
    elements.value = { submit: async () => ({}) };
    stripe.value = { confirmPayment: async () => ({}) };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 500, statusText: "Server Error" })
    );

    const on_error = vi.fn();
    const on_unavailable = vi.fn();
    const Stub = mount({ on_error, on_unavailable });
    const screen = await render(<Stub />);

    await screen.getByTestId("express-btn").click();

    await vi.waitFor(() => expect(on_error).toHaveBeenCalledOnce());
    expect(on_error).toHaveBeenCalledWith(
      "Failed to create donation intent: Server Error"
    );
    expect(on_unavailable).not.toHaveBeenCalled();
  });
});

describe("stripe express: the wallet sheet is told when a payment dies", () => {
  const og_error = console.error;
  beforeAll(() => {
    console.error = vi.fn();
    return () => {
      console.error = og_error;
    };
  });
  afterEach(() => {
    stripe.value = null;
    elements.value = null;
    el.billing = billing_init();
    reported.length = 0;
    payment_failed_mock.mockReset();
    redirect_mock.mockReset();
    vi.restoreAllMocks();
  });

  test("a wallet that hands back no email", async () => {
    // google/apple pay can return details without one. only the sheet can
    // collect a different email, so the sheet is who has to hear about it.
    const { email: _, ...no_email } = billing_init();
    el.billing = no_email;
    elements.value = { submit: async () => ({}) };
    stripe.value = { confirmPayment: async () => ({}) };

    const on_error = vi.fn();
    const Stub = mount({ on_error });
    const screen = await render(<Stub />);
    await screen.getByTestId("express-btn").click();

    await vi.waitFor(() => expect(payment_failed_mock).toHaveBeenCalledOnce());
    // the email is unusable payment data — not an address the sheet would
    // send them back to re-enter
    expect(payment_failed_mock).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "invalid_payment_data" })
    );
    // and nothing was charged: the intent was never created
    expect(redirect_mock).not.toHaveBeenCalled();
  });

  test("an intent our own server refuses", async () => {
    elements.value = { submit: async () => ({}) };
    stripe.value = { confirmPayment: async () => ({}) };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 500, statusText: "Server Error" })
    );

    const Stub = mount({ on_error: vi.fn() });
    const screen = await render(<Stub />);
    await screen.getByTestId("express-btn").click();

    await vi.waitFor(() => expect(payment_failed_mock).toHaveBeenCalledOnce());
    expect(payment_failed_mock).toHaveBeenCalledWith({ reason: "fail" });
  });

  test("a confirm that comes back declined", async () => {
    elements.value = { submit: async () => ({}) };
    stripe.value = {
      confirmPayment: async () => ({
        error: { message: "Your card was declined." },
      }),
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ order_id: "ord_1", client_secret: "cs_1" })
    );

    const Stub = mount({ on_error: vi.fn() });
    const screen = await render(<Stub />);
    await screen.getByTestId("express-btn").click();

    await vi.waitFor(() => expect(payment_failed_mock).toHaveBeenCalledOnce());
    expect(payment_failed_mock).toHaveBeenCalledWith({ reason: "fail" });
  });

  test("a 3DS authentication failure tells the donor without reporting to sentry", async () => {
    elements.value = { submit: async () => ({}) };
    stripe.value = {
      confirmPayment: async () => ({
        error: {
          type: "invalid_request_error",
          code: "payment_intent_authentication_failure",
          message:
            "The provided PaymentMethod has failed authentication. You can provide payment_method_data or a new PaymentMethod.",
        },
      }),
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ order_id: "ord_1", client_secret: "cs_1" })
    );

    const on_error = vi.fn();
    const Stub = mount({ on_error });
    const screen = await render(<Stub />);
    await screen.getByTestId("express-btn").click();

    await vi.waitFor(() => expect(payment_failed_mock).toHaveBeenCalledOnce());
    expect(on_error).toHaveBeenCalledWith(
      "Your bank couldn't verify this card. Try again or use another card."
    );
    expect(reported).toEqual([]);
  });

  test("payment details the element itself rejects", async () => {
    // either/or is not enough: with the sheet told and the donor not, a
    // wallet that closes quietly leaves them staring at an unchanged form
    // with no idea why nothing happened.
    elements.value = {
      submit: async () => ({
        error: { message: "Your postal code is wrong." },
      }),
    };
    stripe.value = { confirmPayment: async () => ({}) };

    const on_error = vi.fn();
    const Stub = mount({ on_error });
    const screen = await render(<Stub />);
    await screen.getByTestId("express-btn").click();

    await vi.waitFor(() => expect(payment_failed_mock).toHaveBeenCalledOnce());
    expect(payment_failed_mock).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "fail" })
    );
    expect(on_error).toHaveBeenCalledWith("Your postal code is wrong.");
  });

  test("a request that throws instead of answering", async () => {
    // a dropped connection rejects the fetch rather than returning !ok. the
    // donor has already authorized in the sheet, so an unhandled throw here
    // leaves it spinning on a payment nobody will ever confirm.
    elements.value = { submit: async () => ({}) };
    stripe.value = { confirmPayment: async () => ({}) };
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));

    const on_error = vi.fn();
    const Stub = mount({ on_error });
    const screen = await render(<Stub />);
    await screen.getByTestId("express-btn").click();

    await vi.waitFor(() => expect(payment_failed_mock).toHaveBeenCalledOnce());
    expect(payment_failed_mock).toHaveBeenCalledWith({ reason: "fail" });
    expect(on_error).toHaveBeenCalledOnce();
    expect(redirect_mock).not.toHaveBeenCalled();
  });

  test("a payment that goes through leaves for the thank-you page", async () => {
    elements.value = { submit: async () => ({}) };
    stripe.value = { confirmPayment: async () => ({}) };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ order_id: "ord_1", client_secret: "cs_1" })
    );

    const Stub = mount({ on_error: vi.fn() });
    const screen = await render(<Stub />);
    await screen.getByTestId("express-btn").click();

    await vi.waitFor(() => expect(redirect_mock).toHaveBeenCalledOnce());
    expect(redirect_mock.mock.calls[0]![0]).toMatchObject({
      dest: {
        url: "https://test.example.com/donations/ord_1",
        is_custom: false,
      },
    });
    // nothing failed — the sheet must not be told otherwise
    expect(payment_failed_mock).not.toHaveBeenCalled();
  });

  test("Stripe and the wallet return to the campaign with this checkout's token", async () => {
    const { config, campaign_return, dest } = campaign_checkout(
      init().base_url
    );
    elements.value = { submit: async () => ({}) };
    const confirm_payment = vi.fn(async () => ({}));
    stripe.value = { confirmPayment: confirm_payment };
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        order_id: "ord_1",
        client_secret: "cs_1",
        campaign_return,
      })
    );

    const Stub = mount({ on_error: vi.fn() }, { config });
    const screen = await render(<Stub />);
    await screen.getByTestId("express-btn").click();

    await vi.waitFor(() =>
      expect(redirect_mock).toHaveBeenCalledWith(
        expect.objectContaining({ dest })
      )
    );
    expect(JSON.parse(String(send.mock.calls[0]![1]?.body))).toMatchObject({
      campaign_id: config.campaign_id,
    });
    expect(confirm_payment).toHaveBeenCalledWith(
      expect.objectContaining({ confirmParams: { return_url: dest.url } })
    );
  });
});

describe("stripe express: donor name from wallet billing details", () => {
  afterEach(() => {
    stripe.value = null;
    elements.value = null;
    el.billing = billing_init();
    reported.length = 0;
    payment_failed_mock.mockReset();
    redirect_mock.mockReset();
    vi.restoreAllMocks();
  });

  test.each([
    [
      "four-word name",
      "Mary Ann Van Dyke",
      { first_name: "Mary", last_name: "Ann Van Dyke" },
      "Mary Ann Van Dyke",
    ],
    [
      "blank name",
      "   ",
      { first_name: undefined, last_name: undefined },
      null,
    ],
    [
      "missing name",
      null,
      { first_name: undefined, last_name: undefined },
      null,
    ],
  ])(
    "%s submits a valid intent and preserves the full name on redirect",
    async (_, raw_name, expected_donor, expected_param) => {
      el.billing = { ...billing_init(), name: raw_name };
      elements.value = { submit: async () => ({}) };
      stripe.value = { confirmPayment: async () => ({}) };
      const fetch_spy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(
          Response.json({ order_id: "ord_1", client_secret: "cs_1" })
        );

      const on_error = vi.fn();
      const Stub = mount(
        { on_error },
        {
          config: {
            id: null,
            success_redirect: "https://partner.example/thanks",
            freq_opts: undefined,
          },
        }
      );
      const screen = await render(<Stub />);
      await screen.getByTestId("express-btn").click();

      await vi.waitFor(() => expect(redirect_mock).toHaveBeenCalledOnce());
      expect(on_error).not.toHaveBeenCalled();
      expect(payment_failed_mock).not.toHaveBeenCalled();

      const body = JSON.parse(String(fetch_spy.mock.calls[0]![1]?.body));
      const parsed = safeParse(intent_schema, body);
      expect(parsed.issues).toBeUndefined();
      expect(body.donor.first_name).toBe(expected_donor.first_name);
      expect(body.donor.last_name).toBe(expected_donor.last_name);

      const dest_url = new URL(redirect_mock.mock.calls[0]![0].dest.url);
      expect(dest_url.searchParams.get("donor_name")).toBe(expected_param);
    }
  );
});

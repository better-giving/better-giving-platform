import {
  ExpressCheckoutElement,
  type ExpressCheckoutElementProps,
  useElements,
  useStripe,
} from "@stripe/react-stripe-js";
import { useRef } from "react";
import { GENERIC_ERROR_MESSAGE } from "@/constants/common";
import type {
  IDonationIntent,
  IDonorAddressFv,
  IStripeIntentReturn,
} from "@/donations";
import { report_degraded, report_error } from "@/errors/report";
import { from_full } from "@/helpers/name";
import { is_auth_failure, stripe_error_reason } from "@/stripe";
import { apply_campaign } from "../../../apply-campaign";
import { post_intent } from "../../../common/post-intent";
import { use_donation_redirect } from "../../../common/redirect";
import {
  donation_return_url,
  type ICampaignReturn,
  type IDonationDest,
} from "../../../common/return-url";
import { use_donation } from "../../../context";
import type { IStripeExpress } from "../use-rhf";

/** the element never came up. same copy for both ways that happens: stripe.js
 * itself was blocked (no element to fail), or the element loaded and failed. */
export const LOAD_FAILED =
  "Express checkout failed to load. Please try another payment method.";

export interface IContentExternal extends Omit<
  IStripeExpress,
  "items" | "is_partial"
> {
  classes?: string;
  on_error: (msg: string) => void;
  /**
   * the block can't be offered at all — the element failed to load (adblock,
   * csp, a network drop). raised before the donor has touched anything, so the
   * caller decides whether it's worth interrupting them. falls back to
   * `on_error` when the caller doesn't handle it. everything that goes wrong
   * *during* a payment stays on `on_error`.
   */
  on_unavailable?: (msg: string) => void;
  /** a wallet button is on screen. an empty ready event is not this. */
  on_shown?: () => void;
  /**
   * the wallet charge went through. raised the moment it does, before the trip
   * to the thank-you page is even attempted — that trip can take up to nine
   * seconds to fail, and the rail may not be able to take a second payment
   * during any of it.
   */
  on_paid?: (dest: IDonationDest) => void;
  /**
   * the wallet payment went through but the browser never left for the
   * thank-you page. not an error — the money moved — so it's the caller's job
   * to say so and hand the donor the destination this passes back.
   */
  on_stuck?: (dest: IDonationDest) => void;
}
export interface IContent extends IContentExternal {
  on_click: ExpressCheckoutElementProps["onClick"];
}
export function Content({
  classes = "",
  on_click,
  on_error,
  on_unavailable,
  on_shown,
  on_paid,
  on_stuck,
  ...x
}: IContent) {
  const { don } = use_donation();
  const elements = useElements();
  const stripe = useStripe();
  const redirect = use_donation_redirect();
  const root_ref = useRef<HTMLDivElement>(null);
  // read during render: a later render rebuilds className from this and would
  // put h-0 and -mt-2 back on a slot that already has a button.
  const shown = useRef(false);
  const on_shown_ref = useRef(on_shown);
  on_shown_ref.current = on_shown;

  const show_if_wallet: NonNullable<ExpressCheckoutElementProps["onReady"]> = (
    ev
  ) => {
    // ready with no method still mounts an empty frame. only a method that
    // will draw a button is allowed to take height.
    const open =
      !!ev.availablePaymentMethods &&
      Object.values(ev.availablePaymentMethods).some(Boolean);
    shown.current = open;
    root_ref.current?.classList.toggle("h-0", !open);
    root_ref.current?.classList.toggle("overflow-hidden", !open);
    root_ref.current?.classList.toggle("-mt-2", !open);
    if (open) on_shown_ref.current?.();
  };

  const on_confirm: ExpressCheckoutElementProps["onConfirm"] = async (ev) => {
    if (!stripe || !elements) return;

    const { error: submit_err } = await elements.submit();
    if (submit_err) {
      // both, not either: the sheet has to close on a failure, and the donor
      // needs the reason somewhere they can still read it once it has.
      ev.paymentFailed({ reason: "fail", message: submit_err.message });
      return on_error(submit_err.message || GENERIC_ERROR_MESSAGE);
    }

    const { billingDetails: b, expressPaymentType } = ev;
    if (!b?.email) {
      // the sheet is the only place a different email can be picked, so it
      // has to hear about it — and it's the payment data that's unusable, not
      // the address, which is the one the sheet would ask them to re-enter.
      ev.paymentFailed({
        reason: "invalid_payment_data",
        message: "We need an email address to send your donation receipt.",
      });
      return on_error("your email was not found in billing details.");
    }
    const { fn, ln } = from_full(b.name);
    const addr: IDonorAddressFv = {
      street: [b.address.line1, b.address.line2].filter(Boolean).join(" "),
      city: b.address.city,
      state: b.address.state,
      country: b.address.country,
      zip_code: b.address.postal_code,
    };

    const intent: IDonationIntent = {
      via: "card",
      via_extra: "",
      to_id: don.recipient.id,
      amount: {
        base: x.base,
        tip: x.tip,
        fee_allowance: x.fee_allowance,
      },
      currency: x.currency,
      frequency: x.frequency,
      source: don.source,
      donor: {
        title: "",
        email: b.email,
        first_name: fn,
        last_name: ln,
        address: addr,
      },
    };

    if (don.program) intent.program = don.program;
    if (don.config?.id) intent.form_id = don.config.id;
    apply_campaign(intent, don.config);

    // everything past here runs with the donor already authorized in the
    // sheet, so no path out of it may be silent — a throw owes the sheet the
    // same answer an error return does.
    try {
      const res = await post_intent(intent);

      if (!res.ok) {
        // nothing the donor can fix in the sheet, but it still has to close on
        // a failure rather than spin on a payment that never gets confirmed
        ev.paymentFailed({ reason: "fail" });
        return on_error(`Failed to create donation intent: ${res.statusText}`);
      }

      const {
        order_id,
        client_secret,
        campaign_return,
      }: IStripeIntentReturn & ICampaignReturn = await res.json();

      // resolved before the confirm: stripe needs it for `confirmParams`
      const dest = donation_return_url({
        donation_id: order_id,
        campaign_return,
        base_url: don.base_url,
        success_redirect: don.config?.success_redirect,
        amount:
          intent.amount.base + intent.amount.tip + intent.amount.fee_allowance,
        currency: intent.currency,
        payment_method: expressPaymentType,
        donor_name: [fn, ln],
      });

      const { error } = await stripe[
        x.frequency !== "one-time" ? "confirmSetup" : "confirmPayment"
      ]({
        elements,
        clientSecret: client_secret,
        confirmParams: { return_url: dest.url },
        redirect: "if_required",
      });

      if (error) {
        if (!is_auth_failure(error.code)) report_error(error);
        ev.paymentFailed({ reason: "fail" });
        return on_error(stripe_error_reason(error) || GENERIC_ERROR_MESSAGE);
      }

      // charged. said before the redirect is attempted, not after it gives up:
      // the sheet closes when this handler returns and the donor is back on a
      // form that still looks untouched, which is exactly when they reach for
      // the button again.
      on_paid?.(dest);

      redirect({
        dest,
        form_id: don.config?.id,
        parent_origin: don.config?.parent_origin,
        on_stuck: () => on_stuck?.(dest),
      });
    } catch (err) {
      // a rejected fetch, a body that isn't json, a throw out of stripe.js
      report_error(err);
      ev.paymentFailed({ reason: "fail" });
      on_error(GENERIC_ERROR_MESSAGE);
    }
  };

  return (
    // empty frame before ready or loaderror. h-0 clips it; -mt-2 cancels the
    // form column's gap so a collapsed slot adds no space.
    <div
      ref={root_ref}
      className={shown.current ? undefined : "h-0 overflow-hidden -mt-2"}
    >
      <ExpressCheckoutElement
        id="express-checkout"
        className={classes}
        onConfirm={on_confirm}
        onClick={on_click}
        onReady={show_if_wallet}
        onLoadError={(ev) => {
          // pre-interaction: the element never came up, so nothing has been paid
          // and no donor action is waiting on an answer.
          //
          // three unrelated failures arrive here. `api_connection_error` is
          // stripe's error `type` for "the browser could not reach us" — the
          // donor's network, nothing to fix. an `invalid_request_error` with a
          // 403 and no `code` is stripe refusing to serve the donor's region
          // (sanctioned countries) — nothing to fix either. anything else is the
          // request we sent, and an amount stripe rejects for the currency lands
          // here too, so it has to stay loud.
          //
          // stripe localises `message` to the donor's browser and the tracker
          // groups on the message, so the stable type/code is what gets reported
          // and the localised error rides along as context.
          const { type: kind, code } = ev.error;
          // `status` rides on the error at runtime but isn't in stripe.js's types
          const is_region_refusal =
            kind === "invalid_request_error" &&
            !code &&
            "status" in ev.error &&
            ev.error.status === 403;
          const report =
            kind === "api_connection_error" || is_region_refusal
              ? report_degraded
              : report_error;
          report(
            new Error(
              `stripe express checkout failed to load: ${kind}${code ? ` (${code})` : ""}`
            ),
            { stripe_error: ev.error }
          );
          (on_unavailable ?? on_error)(LOAD_FAILED);
        }}
        options={{
          layout: { overflow: "never" },
          buttonTheme: {
            googlePay: "white",
            applePay: "white",
          },
          emailRequired: true,
          billingAddressRequired: true,
        }}
      />
    </div>
  );
}

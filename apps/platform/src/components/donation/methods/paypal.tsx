import type { CaptureOrderResponse } from "@better-giving/paypal";
import type {
  Components,
  PayPalV6Namespace,
  SdkInstance,
} from "@paypal/paypal-js/sdk-v6";
import { useEffect, useRef } from "react";
import { href, useRouteLoaderData } from "react-router";
import type { loader as root_loader } from "#/root-loader";
import { paypal_client_id } from "@/constants/env";
import { paypal_currencies } from "@/constants/paypal";
import {
  paypal_capture_outcome,
  type TCaptureOutcome,
} from "@/donations/paypal-capture";
import { paypal_charge } from "@/donations/paypal-charge";
import { donor_fv_init, type IDonationIntent } from "@/donations/schema";
import { report_degraded, report_error } from "@/errors/report";
import { HttpError, json_ok } from "@/helpers/https";
import { apply_campaign } from "../apply-campaign";
import { use_donation_redirect } from "../common/redirect";
import { retry_once } from "../common/retry";
import {
  donation_return_url,
  type ICampaignReturn,
  type IDonationDest,
} from "../common/return-url";
import { use_donation } from "../context";
import type { IPayPalExpress } from "./stripe/use-rhf";

interface IPayPalIntent extends ICampaignReturn {
  tx_id: string;
  don_id: string;
  /** the order's or subscription's charged total, at the currency's scale */
  amount: string;
}

interface IPayPalIntentResponse extends ICampaignReturn {
  tx_id: string;
  don_id?: string;
  amount?: string;
}

interface Props extends IPayPalExpress {
  on_error: (msg: string) => void;
  /**
   * the block can't be offered at all — sdk failed to load, or no funding
   * method is eligible for this currency/flow. raised before the donor has
   * touched anything, so the caller decides whether it's worth interrupting
   * them. falls back to `on_error` when the caller doesn't handle it.
   * everything that goes wrong *during* a payment stays on `on_error`.
   */
  on_unavailable?: (msg: string) => void;
  /** a funding button is in the slot. not raised when none are eligible. */
  on_shown?: () => void;
  /**
   * the payment went through. raised the moment it does, before the trip to
   * the thank-you page is even attempted — that trip can take up to nine
   * seconds to fail, and no rail may take a second payment during it.
   */
  on_paid?: (dest: IDonationDest) => void;
  /**
   * the payment went through but the browser never left for the thank-you
   * page. not an error — the money moved — so the caller says so and hands
   * the donor the destination this passes back.
   */
  on_stuck?: (dest: IDonationDest) => void;
  /**
   * the capture's outcome is unknown — paypal reported a missing or
   * unrecognised status, or our capture call's answer was lost or unreadable —
   * so the money may have moved. called just before the donor is told not to
   * pay again; the caller keeps every rail from taking a second payment.
   */
  on_unconfirmed?: () => void;
  /** this donor has been, or may already have been, charged on one of the
   * rails, so the buttons stay put but no longer open a session. */
  paid?: boolean;
  validate: () => Promise<boolean>;
  classes?: string;
}

type PaypalEnv = "production" | "sandbox";

const COMPONENTS = [
  "paypal-payments",
  "paypal-subscriptions",
  "venmo-payments",
] as const satisfies readonly Components[];
type Sdk = SdkInstance<typeof COMPONENTS>;

// cache the namespace + sdk instance across mounts. v6 does not carry
// currency in the script URL, so we don't re-init when currency changes.
let _ns: Promise<PayPalV6Namespace | null> | null = null;
let _sdk: Promise<Sdk> | null = null;
const get_sdk = (environment: PaypalEnv): Promise<Sdk> => {
  if (_sdk) return _sdk;
  // dynamic import: @vercel/nft still mis-traces the `./sdk-v6` subpath and
  // resolves a static SSR import to the v5 entry on Vercel — even on 10.0.3,
  // which added the `default` export condition (that bump did NOT fix it; see
  // the reverted #61). crashes the function with "does not provide an export
  // named 'loadCoreSdkScript'". browser bundle is fine; only SSR needs gating.
  if (!_ns)
    _ns = import("@paypal/paypal-js/sdk-v6").then((m) =>
      m.loadCoreSdkScript({ environment })
    );
  const sdk = _ns.then((ns) => {
    if (!ns) throw new Error("paypal v6 namespace failed to load");
    return ns.createInstance({
      clientId: paypal_client_id,
      components: COMPONENTS,
    });
  });
  // reset on failure so the next mount can retry — a transient network
  // / csp blip at first load shouldn't poison the page for the whole session.
  sdk.catch(() => {
    if (_sdk === sdk) {
      _sdk = null;
      _ns = null;
    }
  });
  _sdk = sdk;
  return sdk;
};

export function Paypal({
  classes = "",
  on_error,
  on_unavailable,
  on_shown,
  on_paid,
  on_stuck,
  on_unconfirmed,
  paid,
  validate,
  ...p
}: Props) {
  const { don } = use_donation();
  const container_ref = useRef<HTMLDivElement>(null);
  const root_ref = useRef<HTMLDivElement>(null);
  // read during render: a later render rebuilds className from props and would
  // put h-0 back. state would re-render and wipe the buttons this effect adds.
  // -mt-2 rides with the clip: it cancels the form column's gap while empty.
  const shown = useRef(false);

  const { currency, frequency, is_partial } = p;
  const is_recurring = frequency !== "one-time";

  // refs for values read at call-time so the effect only re-runs on flow-shape
  // changes (currency / one-time vs recurring), not on every form field edit.
  const props_ref = useRef(p);
  props_ref.current = p;
  const don_ref = useRef(don);
  don_ref.current = don;
  const on_error_ref = useRef(on_error);
  on_error_ref.current = on_error;
  const on_unavailable_ref = useRef(on_unavailable ?? on_error);
  on_unavailable_ref.current = on_unavailable ?? on_error;
  const on_shown_ref = useRef(on_shown);
  on_shown_ref.current = on_shown;
  const on_paid_ref = useRef(on_paid);
  on_paid_ref.current = on_paid;
  const on_stuck_ref = useRef(on_stuck);
  on_stuck_ref.current = on_stuck;
  const on_unconfirmed_ref = useRef(on_unconfirmed);
  on_unconfirmed_ref.current = on_unconfirmed;
  // read at click time: the buttons are mounted once, in an effect keyed on
  // flow shape, so a prop change must reach them without a remount.
  const paid_ref = useRef(paid);
  paid_ref.current = paid;
  const redirect = use_donation_redirect();
  const redirect_ref = useRef(redirect);
  redirect_ref.current = redirect;

  const root_data = useRouteLoaderData<typeof root_loader>("root");
  const paypal_env = root_data?.paypal_env;

  useEffect(() => {
    let mounted = true;
    let cleanup: (() => void) | null = null;
    shown.current = false;
    root_ref.current?.classList.add("h-0", "overflow-hidden", "-mt-2");

    if (!paypal_env) {
      report_error(new Error("paypal_env is not configured"));
      on_unavailable_ref.current(
        "PayPal failed to load. Please try another payment method."
      );
      return;
    }

    const init = async () => {
      // get_sdk clears its cache on failure, so the second call re-runs the
      // whole chain — chunk import, script tag, createInstance — rather than
      // handing back the first attempt's rejection. same for loadCoreSdkScript,
      // which only reuses a <script> still marked pending.
      const sdk = await retry_once(() => get_sdk(paypal_env));
      if (!mounted || !container_ref.current) return;

      // v6 eligibility check — funding methods are not chosen by url params
      const methods = await retry_once(() =>
        sdk.findEligibleMethods({
          currencyCode: currency,
          paymentFlow: is_recurring ? "RECURRING_PAYMENT" : "ONE_TIME_PAYMENT",
        })
      );
      if (!mounted || !container_ref.current) return;

      const pp_eligible = methods.isEligible("paypal");
      // venmo is us-only and one-time only (no subscription support)
      const vm_eligible = !is_recurring && methods.isEligible("venmo");

      if (!pp_eligible && !vm_eligible) {
        return on_unavailable_ref.current(
          `PayPal not available for ${currency.toUpperCase()}`
        );
      }

      const reveal = () => {
        shown.current = true;
        root_ref.current?.classList.remove("h-0", "overflow-hidden", "-mt-2");
        on_shown_ref.current?.();
      };

      // returns both ids so each click can capture its own (no shared mutable
      // state — a rapid double-click must not let intent B's don_id overwrite
      // intent A's and silently misroute capture).
      const create_intent = async (
        method: "paypal" | "venmo"
      ): Promise<IPayPalIntent> => {
        const { amnt, tip, fee_allowance, frequency } = props_ref.current;
        const d = don_ref.current;
        const intent: IDonationIntent = {
          frequency,
          amount: { base: amnt, tip, fee_allowance },
          currency,
          donor: donor_fv_init,
          via: "paypal",
          // venmo rides paypal's rail; the api names it in a refusal
          via_extra: method === "venmo" ? "venmo" : "",
          to_id: d.recipient.id,
          source: d.source,
        };
        if (d.program) intent.program = d.program;
        if (d.config?.id) intent.form_id = d.config.id;
        apply_campaign(intent, d.config);

        const { tx_id, don_id, amount, campaign_return } = await fetch(
          href("/api/donation-intents"),
          { method: "POST", body: JSON.stringify(intent) }
        ).then((res) => json_ok<IPayPalIntentResponse>(res));
        return {
          tx_id,
          campaign_return,
          don_id: don_id ?? "",
          // a deploy older than this bundle answers without it
          amount:
            amount ??
            paypal_charge(
              { base: amnt, tip, fee_allowance },
              paypal_currencies[currency] ?? 2
            ).total,
        };
      };

      const build_redirect_url = (
        { don_id, amount, campaign_return }: IPayPalIntent,
        payment_method: string,
        donor_name?: { given_name?: string; surname?: string }
      ) => {
        const d = don_ref.current;
        return donation_return_url({
          donation_id: don_id,
          campaign_return,
          base_url: d.base_url,
          success_redirect: d.config?.success_redirect,
          // the other rails send a js number's string ("10.5", not "10.50")
          amount: String(+amount),
          currency,
          payment_method,
          donor_name: [donor_name?.given_name, donor_name?.surname],
        });
      };

      const do_redirect = (dest: IDonationDest) => {
        const d = don_ref.current;
        // charged. said before the redirect is attempted rather than after it
        // gives up — the popup has closed by now and the form behind it still
        // looks untouched.
        on_paid_ref.current?.(dest);
        redirect_ref.current({
          dest,
          form_id: d.config?.id,
          parent_origin: d.config?.parent_origin,
          on_stuck: () => on_stuck_ref.current?.(dest),
        });
      };

      const on_session_error = (err: unknown) => {
        // session.start can fail for CSP / popup-blocked / network reasons.
        // surface a friendly fallback so donor can try another method.
        console.warn("paypal session error", err);
        on_error_ref.current(
          "PayPal failed. Please try another payment method."
        );
      };

      // the donor's answer to a refused intent is our api's own sentence. read
      // off the intent request, not the session: the sdk hands onError a
      // wrapped error without it. attached before session.start chains on the
      // same promise, so it runs first and the session's error for this click
      // can't overwrite it. one report per click: the sdk can fail a session
      // through both onError and start's rejection.
      const session_error_for = (intent_promise: Promise<unknown>) => {
        let reported = false;
        intent_promise.catch((err) => {
          if (!(err instanceof HttpError && err.refused)) return;
          reported = true;
          on_error_ref.current(err.message);
        });
        return (err: unknown) => {
          if (reported) return;
          reported = true;
          on_session_error(err);
        };
      };

      // one-time approval: PATCH our server to capture, then redirect.
      // works for both paypal and venmo (server reads payment_source.{paypal|venmo}).
      // own try/catch — paypal v6 may not forward post-approval rejections to
      // session onError, and silent failure here means a donor authorized a
      // real payment with no confirmation. always surface something.
      // don_id is captured per-click via the intent promise, not shared state.
      const handle_one_time_approve = async (
        intent: IPayPalIntent,
        order_id: string,
        method: "PayPal" | "Venmo"
      ) => {
        const { don_id } = intent;
        // a second payment could charge twice
        const tell_unconfirmed = () => {
          on_unconfirmed_ref.current?.();
          on_error_ref.current(
            `We couldn't confirm your payment yet. Please don't pay again. Check your email for a receipt from ${method}, or contact us.`
          );
        };

        let body: CaptureOrderResponse;
        let outcome: TCaptureOutcome;
        try {
          const res = await fetch(href("/api/donation-intents"), {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ order_id, don_id }),
          });
          if (!res.ok) throw new Error(`paypal capture answered ${res.status}`);
          body = await res.json();
          ({ outcome } = paypal_capture_outcome(body));
        } catch (err) {
          // paypal may have captured before the answer was lost; only a
          // decline the server read from paypal invites another payment
          report_degraded(err, { order_id, don_id });
          return tell_unconfirmed();
        }

        if (outcome === "declined") {
          return on_error_ref.current(
            `${method} declined the payment. Please try again or use another payment method.`
          );
        }
        if (outcome === "unknown") return tell_unconfirmed();

        try {
          const { payment_source = {} } = body;
          const ps_id = Object.keys(payment_source)[0] || "paypal";
          const ps = payment_source.paypal || payment_source.venmo;
          const onhold_id = body.purchase_units?.[0]?.custom_id || don_id;
          if (!onhold_id) return tell_unconfirmed();

          do_redirect(
            build_redirect_url(
              { ...intent, don_id: onhold_id },
              ps_id,
              ps?.name
            )
          );
        } catch (err) {
          report_error(err, { order_id, don_id });
          on_unconfirmed_ref.current?.();
          on_error_ref.current(
            "Your payment went through, but we couldn't load the confirmation page. Please don't pay again. Check your email for a receipt."
          );
        }
      };

      const mounted_btns: HTMLElement[] = [];

      if (pp_eligible) {
        const btn = document.createElement("paypal-button");
        btn.className = "paypal-gold w-full";
        btn.addEventListener("click", () => {
          // already charged on some rail: no session, and — just as important
          // — no intent created for one that will never be paid.
          if (paid_ref.current) return;
          // each click owns its intent_promise — no shared mutable don_id.
          const intent_promise = create_intent("paypal");
          const on_click_error = session_error_for(intent_promise);
          if (is_recurring) {
            const session = sdk.createPayPalSubscriptionPaymentSession({
              onApprove: async () => {
                try {
                  // server set custom_id=don.id on subscription; donation row
                  // enriched from BILLING.SUBSCRIPTION.ACTIVATED webhook.
                  do_redirect(
                    build_redirect_url(await intent_promise, "paypal")
                  );
                } catch (err) {
                  report_error(err);
                  on_error_ref.current(
                    "Subscription failed. Please contact support."
                  );
                }
              },
              onError: on_click_error,
            });
            session
              .start(
                { presentationMode: "auto" },
                intent_promise.then(({ tx_id }) => ({ subscriptionId: tx_id }))
              )
              .catch(on_click_error);
          } else {
            const session = sdk.createPayPalOneTimePaymentSession({
              onApprove: async ({ orderId }) => {
                await handle_one_time_approve(
                  await intent_promise,
                  orderId,
                  "PayPal"
                );
              },
              onError: on_click_error,
            });
            session
              .start(
                { presentationMode: "auto" },
                intent_promise.then(({ tx_id }) => ({ orderId: tx_id }))
              )
              .catch(on_click_error);
          }
        });
        container_ref.current.appendChild(btn);
        mounted_btns.push(btn);
      }

      if (vm_eligible) {
        const btn = document.createElement("venmo-button");
        btn.className = "venmo-blue w-full";
        btn.addEventListener("click", () => {
          if (paid_ref.current) return;
          const intent_promise = create_intent("venmo");
          const on_click_error = session_error_for(intent_promise);
          const session = sdk.createVenmoOneTimePaymentSession({
            onApprove: async ({ orderId }) => {
              await handle_one_time_approve(
                await intent_promise,
                orderId,
                "Venmo"
              );
            },
            onError: on_click_error,
          });
          session
            .start(
              { presentationMode: "auto" },
              intent_promise.then(({ tx_id }) => ({ orderId: tx_id }))
            )
            .catch(on_click_error);
        });
        container_ref.current.appendChild(btn);
        mounted_btns.push(btn);
      }

      cleanup = () => {
        for (const b of mounted_btns) b.remove();
      };
      if (mounted_btns.length > 0) reveal();
    };

    init().catch((err) => {
      // loadCoreSdkScript / createInstance / findEligibleMethods can fail for
      // CSP / extension / network reasons. surface a friendly fallback. the sdk
      // discards the upstream cause, so a donor who can't reach paypal.com and
      // a paypal incident are indistinguishable here — degraded either way, and
      // an incident shows up as a rate change rather than one loud event.
      report_degraded(err);
      if (mounted) {
        on_unavailable_ref.current(
          "PayPal failed to load. Please try another payment method."
        );
      }
    });

    return () => {
      mounted = false;
      cleanup?.();
    };
  }, [currency, is_recurring, paypal_env]);

  return (
    <div
      ref={root_ref}
      className={`relative isolate ${shown.current ? "" : "h-0 overflow-hidden -mt-2"} ${classes}`}
    >
      {is_partial && (
        // a shield over the sdk's own buttons, not a control: its whole job is
        // to swallow a click on an unfilled form and run validation, so it is
        // out of the tab order and out of the a11y tree. a keyboard donor
        // reaches the form fields it is complaining about, never this.
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          data-testid="paypal-gate"
          className="absolute inset-0 z-10 cursor-pointer pointer-events-auto"
          onClick={() => validate()}
        />
      )}
      <div
        ref={container_ref}
        className={`flex flex-col gap-2 ${is_partial ? "pointer-events-none" : ""}`}
        style={{
          // v6 web component css vars per docs
          ["--paypal-button-border-radius" as string]: "4px",
        }}
      />
    </div>
  );
}

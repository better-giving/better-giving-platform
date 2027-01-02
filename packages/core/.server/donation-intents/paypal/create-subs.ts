import type { ITo } from "@/donations";
import type { ICharge } from "@/donations/paypal-charge";
import { base_url, paypal as paypal_env } from "$/env";
import { paypal } from "$/kit/paypal";

type TFreq = "monthly" | "weekly" | "annual";

export interface IInput {
  order_id: string;
  to: Pick<ITo, "to_id" | "to_type">;
  currency: string;
  freq: TFreq;
  charge: ICharge;
}

/** our cap on what a cycle bills: less than this many whole units, in any
 * currency */
export const CYCLE_CAP = 100_000;

// read per call: this module loads with every donation rail, so a bad plan
// var must fail its own frequency, not the import
const plan_id_of = (freq: TFreq, currency: string): string => {
  const raw = paypal_env.plans[freq];
  const id = raw
    ? (JSON.parse(raw) as Record<string, string>)[currency]
    : undefined;
  if (!id) throw new Error(`no paypal ${freq} plan for ${currency}`);
  return id;
};

export const create_subs = async (i: IInput): Promise<string> => {
  const plan_id = plan_id_of(i.freq, i.currency);
  const donate_path = i.to.to_type === "fund" ? "donate-fund" : "donate";

  // order_id is stable per intent — use it as the idempotency key so a retry
  // after a timeout returns the original subscription instead of a duplicate
  const { id = "invalid subs id" } = await paypal.create_subscription(
    {
      custom_id: i.order_id,
      plan_id: plan_id,
      // one subscription at the gift's exact total, in place of the plan's price
      // of one unit of its currency. a total with decimals can't be the
      // quantity: paypal's api refuses "25.50", and accepts "25.00" but its
      // checkout window then closes on an error
      quantity: "1",
      plan: {
        billing_cycles: [
          {
            sequence: 1,
            // until cancelled
            total_cycles: 0,
            pricing_scheme: {
              fixed_price: {
                currency_code: i.currency,
                value: i.charge.total,
              },
            },
          },
        ],
      },
      auto_renewal: true,
      application_context: {
        // a gift ships nothing. unset, paypal asks a donor paying by card for a
        // shipping address, then can't create the subscription
        shipping_preference: "NO_SHIPPING",
        // approving on paypal's page starts the subscription, with no step
        // left for us to activate it
        user_action: "SUBSCRIBE_NOW",
        // paypal's spec requires both. only a full-page visit to paypal ends at
        // them, and our donation form opens paypal in a window. the gift's page
        // thanks the donor, so a cancelled gift goes back to the form
        return_url: `${base_url}/donations/${i.order_id}`,
        cancel_url: `${base_url}/${donate_path}/${i.to.to_id}`,
      },
      // omit start_time so paypal starts billing on approval and shows the gift
      // total instead of $0.00 on its card checkout page
    },
    `subs-${i.order_id}`
  );

  return id;
};

import type {
  CreateOrderRequest,
  PurchaseUnitsRequest,
} from "@better-giving/paypal";
import type { ITo } from "@/donations";
import { fmt_minor, type ICharge } from "@/donations/paypal-charge";
import { base_url } from "$/env";
import { paypal } from "$/kit/paypal";

interface IInput {
  order_id: string;
  currency: string;
  to: Pick<ITo, "to_id" | "to_type">;
  npo_name: string;
  charge: ICharge;
  via_extra?: string;
}

type Item = NonNullable<PurchaseUnitsRequest["items"]>[number];

export const create_order = async ({
  order_id,
  currency: c,
  to,
  npo_name,
  charge: { minor, total, scale },
  via_extra,
}: IInput): Promise<string> => {
  const line = (name: string, minor: number): Item => ({
    name,
    quantity: "1",
    unit_amount: { currency_code: c, value: fmt_minor(minor, scale) },
    category: "DONATION",
  });

  const items = [line(`Donation to ${npo_name}`, minor.base)];
  if (minor.tip) items.push(line("Donation to Better Giving", minor.tip));
  if (minor.fee_allowance)
    items.push(line("Fee coverage", minor.fee_allowance));

  const p: PurchaseUnitsRequest = {
    custom_id: order_id,
    amount: {
      value: total,
      currency_code: c,
      breakdown: { item_total: { currency_code: c, value: total } },
    },
    items,
  };

  const donate_path = to.to_type === "fund" ? "donate-fund" : "donate";
  const payment_source: CreateOrderRequest["payment_source"] =
    via_extra === "venmo"
      ? {
          venmo: {
            experience_context: {
              // venmo_wallet_experience_context has no return_url/cancel_url
              shipping_preference: "NO_SHIPPING",
            },
          },
        }
      : {
          paypal: {
            experience_context: {
              shipping_preference: "NO_SHIPPING",
              // approval captures immediately with no post-return review step
              user_action: "PAY_NOW",
              // fallback URLs for redirect/app-switch, matching create_subs
              return_url: `${base_url}/donations/${order_id}`,
              cancel_url: `${base_url}/${donate_path}/${to.to_id}`,
            },
          },
        };

  // order_id is stable per intent — use it as the idempotency key so a retry
  // after a timeout returns the original order instead of a duplicate
  const { id = "invalid id" } = await paypal.create_order(
    {
      intent: "CAPTURE",
      purchase_units: [p],
      payment_source,
    },
    `order-${order_id}`
  );

  return id;
};

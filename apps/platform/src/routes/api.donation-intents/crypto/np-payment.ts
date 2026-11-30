import type { Payment } from "#/types/crypto";
import type { NP } from "@/nowpayments/types";
import { nowpayments } from "$/env";
import { np } from "$/kit/nowpayments";

export interface Order {
  id: string;
  description: string;
  amount: number;
  usdpu: number;
  /** nowpayments converts `price_amount` back at its own rate, so pricing at it lands on `amount` */
  price_usdpu: number;
  currency: string;
}

export interface IDepositOrder {
  /** ours, sent as `order_id`: every ipn of the payment names it */
  order_id: string;
  description: string;
  price_usd: number;
  pay_currency: string;
  webhook_url: string;
}

/** an invoice, then its payment: the address and amount the donor sends to */
export async function np_deposit(o: IDepositOrder): Promise<NP.NewPayment> {
  const invoice = await np.invoice({
    price_amount: o.price_usd,
    price_currency: "usd",
    pay_currency: o.pay_currency,
    ipn_callback_url: o.webhook_url,
    order_id: o.order_id,
    order_description: o.description,
  });

  return np.payment_invoice({
    iid: invoice.id,
    pay_currency: o.pay_currency,
    order_description: o.description,
    // simulated outcome; only the sandbox host accepts it
    case: nowpayments.is_sandbox ? "success" : undefined,
  });
}

export async function crypto_payment(
  order: Order,
  webhook_url: string
): Promise<Payment> {
  const p = await np_deposit({
    order_id: order.id,
    description: order.description,
    price_usd: order.amount * order.price_usdpu,
    pay_currency: order.currency,
    webhook_url,
  });

  return {
    id: p.payment_id,
    order_id: order.id,
    address: p.pay_address,
    extra_address: p.payin_extra_id ?? undefined,
    amount: p.pay_amount,
    currency: p.pay_currency,
    description: order.description,
    usdpu: order.usdpu,
  };
}

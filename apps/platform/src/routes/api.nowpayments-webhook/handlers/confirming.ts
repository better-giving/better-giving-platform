import type { IDonation } from "@/donations";
import { usdpu_of } from "@/nowpayments/usdpu";
import { nowpayments } from "$/env";
import { np } from "$/kit/nowpayments";
import { type IPayment, paid_amount } from "./payment";
import type { Action } from "./status";
import { write_on } from "./write";

export async function handle_confirming(
  payment: IPayment,
  order: IDonation
): Promise<Action> {
  const usdpu = await usdpu_of(np, payment.pay_currency);

  return write_on(order.id, payment, { repeat: false }, "confirm", {
    status: "confirmed",
    amount: paid_amount(payment, order, nowpayments.simulate),
    currency: order.currency,
    upusd: 1 / usdpu,
  });
}

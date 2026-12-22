import { tokens_map } from "@better-giving/crypto";
import type { IAmount, IDonation, ISettlement } from "@/donations";
import { amnt_sum, partition } from "@/donations/helpers";
import type { NP } from "@/nowpayments/types";
import type { Alert } from "@/slack";

/** an alert the caller sends; mapping a payload never sends one itself */
export type Warning = Omit<Alert, "from">;

export interface Mapped<T> {
  value: T;
  warnings: Warning[];
}

/** the ids and status a log line or alert names a payment by. a notice also
 * carries the donor's wallet and email, which belong in neither */
export type IPaymentRef = Pick<
  NP.PaymentPayload,
  "payment_id" | "order_id" | "payment_status" | "parent_payment_id"
>;

/**
 * the payment the handlers act on: nowpayments' own record of it, looked up by
 * the notice's payment id. the donor's wallet and email are left out of it.
 */
export interface IPayment
  extends
    IPaymentRef,
    Pick<
      NP.PaymentStatus,
      | "pay_amount"
      | "pay_currency"
      | "actually_paid"
      | "outcome_amount"
      | "outcome_currency"
    > {
  order_id: string;
  /** the notice's, unconfirmed: the lookup carries no fee. `fee_usd` limits it */
  fee: NP.Payment.Fee | null;
}

/** usd per unit of the outcome currency and of `fee.currency`; `null` when no rate was found */
export interface SettleRates {
  outcome_usdpu: number;
  fee_usdpu: number | null;
}

export const ref_of = (p: IPaymentRef): string =>
  `payment:${p.payment_id} order:${p.order_id} status:${p.payment_status}` +
  (p.parent_payment_id != null ? ` parent:${p.parent_payment_id}` : "");

/**
 * the ids ride top-level because workers logs filters on top-level keys only;
 * `order_id` there joins this trail to a report's indexed `order_id`
 */
export const log_ipn = (p: IPaymentRef, msg: string): void =>
  console.info({
    event: "nowpayments_webhook",
    provider: "nowpayments",
    msg,
    order_id: p.order_id,
    payment_id: p.payment_id,
    status: p.payment_status,
    ...(p.parent_payment_id != null && {
      parent_payment_id: p.parent_payment_id,
    }),
    ref: ref_of(p),
  });

/** the order's tip and fee allowance, proportioned over what actually arrived */
export const paid_amount = (
  payment: IPayment,
  order: Pick<IDonation, "amount">,
  simulate: boolean
): IAmount => {
  // simulated payments pay nothing real; credit the order's own amount
  const paid = simulate ? amnt_sum(order.amount) : payment.actually_paid;
  return partition(order.amount)(paid);
};

/**
 * a fee is what the deposit lost on the way to the outcome. nowpayments
 * converted at its own rate before the settle reads one, so the deposit's
 * value is taken 10% higher: more than a coin usually moves between the two.
 */
const RATE_ROOM = 1.1;

/**
 * the most a settled payment's fee can be. the outcome stands in for a deposit
 * worth less than it, so a fee up to 10% of the outcome is always allowed.
 */
const settled_fee_limit = (net_usd: number, gross_usd: number): number =>
  Math.max(gross_usd, net_usd) * RATE_ROOM - net_usd;

/** a failed payment's `outcome_amount` is a forecast, so only its deposit limits the fee */
export const failed_fee_limit = (gross_usd: number): number =>
  gross_usd * RATE_ROOM;

/**
 * the payment's three fee parts in usd, at most `limit`. they are denominated
 * in `fee.currency`, which need not be the outcome currency, so they take that
 * currency's rate.
 */
export function fee_usd(
  payment: IPayment,
  fee_usdpu: number | null,
  limit: number
): Mapped<number> {
  const { fee } = payment;
  if (!fee) return { value: 0, warnings: [] };

  const total = fee.depositFee + fee.serviceFee + fee.withdrawalFee;
  if (total === 0) return { value: 0, warnings: [] };

  if (!Number.isFinite(total) || total < 0) {
    return {
      value: 0,
      warnings: [
        {
          title: "Fee recorded as 0: the notice's fee is not an amount",
          type: "ERROR",
          body: ref_of(payment),
        },
      ],
    };
  }

  if (fee_usdpu != null && Number.isFinite(fee_usdpu) && fee_usdpu > 0) {
    const value = total * fee_usdpu;
    if (value <= limit) return { value, warnings: [] };
    return {
      value: limit,
      warnings: [
        {
          title: "Fee limited: the notice's is more than the payment allows",
          type: "ERROR",
          body: `${ref_of(payment)}. Check the payment's fee in the NOWPayments dashboard.`,
        },
      ],
    };
  }
  return {
    value: 0,
    warnings: [
      {
        title: "Fee recorded as 0: no usd rate for fee currency",
        type: "ERROR",
        body: `${ref_of(payment)} fee:${total} ${fee.currency.toUpperCase()}`,
      },
    ],
  };
}

/**
 * settlement currency is USDC ( set in account), regardless of chain
 * fiat equivalents (actual_paid_amount_fiat) in "usd" set in account
 *
 * @param gross_usd - what the deposit was worth
 */
export function to_settlement(
  payment: IPayment,
  rates: SettleRates,
  gross_usd: number,
  date: string
): Mapped<ISettlement> {
  const code = payment.outcome_currency.toUpperCase();
  const outcome_token = tokens_map[code];
  const net = payment.outcome_amount * rates.outcome_usdpu;
  const fee = fee_usd(
    payment,
    rates.fee_usdpu,
    settled_fee_limit(net, gross_usd)
  );
  const warnings: Warning[] = outcome_token
    ? []
    : [
        {
          title: "Outcome currency missing from token map",
          body: `${ref_of(payment)} outcome:${code}`,
        },
      ];

  /** all in usd */
  return {
    value: {
      id: payment.payment_id.toString(),
      date,
      net,
      fee: fee.value,
      currency: outcome_token?.code ?? code,
    },
    warnings: [...warnings, ...fee.warnings],
  };
}

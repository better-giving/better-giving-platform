import { NowpaymentsError } from "@/nowpayments";
import type { NP } from "@/nowpayments/types";
import type { INowpaymentsRecheckPayload } from "@/queue";
import { np } from "$/kit/nowpayments";
import { type INotice, notify, notify_daily } from "./notice";
import { type IPayment, log_ipn, ref_of } from "./payment";

/** how far along a payment is. `expired` and `failed` are alternative ends, so
 * they rank the same */
const RANK: Record<NP.Payment.Status, number> = {
  waiting: 0,
  confirming: 1,
  confirmed: 2,
  sending: 3,
  expired: 4,
  failed: 4,
  partially_paid: 5,
  finished: 6,
  refunded: 7,
};

/** undefined for a status nowpayments added after these types were written */
const rank_of = (status: string): number | undefined =>
  Object.hasOwn(RANK, status) ? RANK[status as NP.Payment.Status] : undefined;

const settles = (status: NP.Payment.Status): boolean =>
  status === "finished" || status === "partially_paid";

/** a payment past `confirming` with no outcome yet still only confirms the row */
const acted_on_as = (status: NP.Payment.Status): NP.Payment.Status =>
  status === "confirmed" || status === "sending" ? "confirming" : status;

/** settling and failing both weigh the fee, final only in that outcome's own notice */
const has_final_fee = (n: Claim, outcome: NP.Payment.Status): boolean => {
  if (settles(outcome)) return settles(n.payment_status);
  return outcome !== "failed" || n.payment_status === "failed";
};

/** what a notice says about its payment, none of it proven */
type Claim = INowpaymentsRecheckPayload;

/** nowpayments' record can't be read or is behind the notice: nothing is
 * written, and a later look can still bear it out */
export class UnconfirmedError extends Error {
  readonly why: string;
  constructor(why: string) {
    super(`nowpayments notice unconfirmed: ${why}`);
    this.name = "UnconfirmedError";
    this.why = why;
  }
}

/** a notice's own values, safe in a dedupe key and in a staff message */
const plain = (v: unknown): string =>
  String(v)
    .replace(/[^\w.-]/g, "")
    .slice(0, 64);

const notice_ref = (n: Claim): string =>
  `payment:${plain(n.payment_id)} order:${plain(n.order_id)} status:${plain(n.payment_status)}` +
  (n.parent_payment_id != null ? ` parent:${plain(n.parent_payment_id)}` : "");

/** the id goes into the lookup's path, so only a whole number is one */
const payment_id_of = (n: Claim): number | null => {
  const id = Number(/^\d+$/.test(String(n.payment_id)) ? n.payment_id : NaN);
  return Number.isSafeInteger(id) ? id : null;
};

/** never the response body, which can echo the payment */
const failure = (err: unknown): string => {
  if (err instanceof NowpaymentsError) return `http ${err.http_status}`;
  if (err instanceof Error && err.name === "TimeoutError") return "timed out";
  return "no answer";
};

const stuck_notice = (n: Claim, title: string, body: string): INotice => ({
  key: `nowpayments-unconfirmed_${plain(n.payment_id)}_${plain(n.order_id)}_${plain(n.payment_status)}`,
  alert: {
    title,
    type: "ERROR",
    body:
      `${notice_ref(n)} ${body} ` +
      "Compare the payment in the NOWPayments dashboard with the donation.",
  },
});

const unconfirmed_notice = (n: Claim, why: string): INotice =>
  stuck_notice(
    n,
    "Payment notice not confirmed by NOWPayments",
    `lookup: ${why}. Nothing was written, and it isn't checked again.`
  );

/** staff hear of a notice whose last re-check failed */
export const give_up = (n: Claim, err: unknown): Promise<void> =>
  notify_daily(
    err instanceof UnconfirmedError
      ? unconfirmed_notice(n, err.why)
      : stuck_notice(
          n,
          "Payment notice could not be recorded",
          "The last try to record it failed, and it isn't tried again."
        )
  );

const same_id = (a: unknown, b: unknown): boolean =>
  String(a ?? "") === String(b ?? "");

/**
 * the payment a notice names, as nowpayments' own record has it; null when
 * there is nothing to act on. throws `UnconfirmedError` when the record can't
 * be read or is behind the notice.
 */
export async function look_up(
  n: Claim,
  timeout_ms?: number
): Promise<IPayment | null> {
  const payment_id = payment_id_of(n);
  if (payment_id === null) {
    // no later look can find it either
    await notify_daily(unconfirmed_notice(n, "not a payment id"));
    return null;
  }

  let found: NP.PaymentStatus;
  try {
    found = await np.get_payment(payment_id, timeout_ms);
  } catch (err) {
    throw new UnconfirmedError(failure(err));
  }

  // neither id ever changes, so a later look can't bear this out
  if (
    !found.order_id ||
    !same_id(found.order_id, n.order_id) ||
    !same_id(found.parent_payment_id, n.parent_payment_id)
  ) {
    await notify({
      key: `nowpayments-mismatch_${payment_id}_${plain(n.payment_status)}`,
      alert: {
        title: "Payment notice contradicts NOWPayments",
        type: "ERROR",
        body:
          `${notice_ref(n)} looked up order:${found.order_id ?? "none"} ` +
          `parent:${found.parent_payment_id ?? "none"}. Nothing was written. ` +
          "Check the payment in the NOWPayments dashboard.",
      },
    });
    log_ipn(n, "contradicts the lookup");
    return null;
  }

  const said = rank_of(n.payment_status);
  const is = rank_of(found.payment_status);
  if (said !== undefined && (is === undefined || is < said)) {
    throw new UnconfirmedError(`status ${plain(found.payment_status)}`);
  }

  const payment: IPayment = {
    payment_id,
    order_id: found.order_id,
    parent_payment_id: found.parent_payment_id ?? null,
    payment_status: acted_on_as(found.payment_status),
    pay_amount: found.pay_amount,
    pay_currency: found.pay_currency,
    actually_paid: found.actually_paid,
    outcome_amount: found.outcome_amount,
    outcome_currency: found.outcome_currency,
    // typed non-null, but failed payloads have been seen without one
    fee: n.fee ?? null,
  };

  // an earlier step's notice arriving late: the outcome sends one of its own
  if (!has_final_fee(n, payment.payment_status)) {
    log_ipn(payment, `left to its own notice, not ${ref_of(n)}`);
    return null;
  }
  return payment;
}

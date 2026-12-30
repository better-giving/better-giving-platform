import { PayPalApiError } from "@better-giving/paypal";
import { PAYPAL_FUNDING_REFUSED } from "@/donations/paypal-capture";
import { report_degraded } from "@/errors/report";
import {
  type IPaypalOrderCapturePayload,
  PAYPAL_CAPTURE_DELAY_S,
} from "@/queue";
import { paypal } from "$/kit/paypal";
import { fiat_monitor } from "$/kit/slack";

const issues_of = (e: PayPalApiError): string[] => {
  try {
    const { details } = JSON.parse(e.body) as {
      details?: { issue?: string }[];
    };
    return details?.flatMap((d) => (d.issue ? [d.issue] : [])) ?? [];
  } catch {
    return [];
  }
};

/** the queue's first retry can follow within seconds, so it can pass for the
 * first; every retry after it is more than a minute past due */
const is_retry = (scheduled_at: string | undefined) =>
  !scheduled_at ||
  Date.now() - Date.parse(scheduled_at) > (PAYPAL_CAPTURE_DELAY_S + 60) * 1000;

/**
 * the fallback capture for an approval whose browser never captured — a closed
 * tab, a dropped network. only an order paypal still shows APPROVED is
 * captured, under the browser's own request id, so a capture that went through
 * is never made twice. one paypal refused the browser is tried again: its order
 * still shows APPROVED, and the request id doesn't hold a refusal. the webhook
 * settles the donation when a capture completes and fails it when paypal denies
 * a held one; a refusal here is only reported, and the donation stays open.
 *
 * a throw asks the queue for a retry. the donor has left, so once retrying,
 * each failure alerts ops: the consumer hands no retry count down to say which
 * is the last, and after it the message sits in the DLQ with the order
 * uncaptured.
 */
export async function handle_paypal_order_capture(
  p: IPaypalOrderCapturePayload
) {
  try {
    await capture_if_approved(p);
  } catch (e) {
    if (is_retry(p.scheduled_at)) await alert_ops(p, e);
    throw e;
  }
}

/** never throws: the capture's own error is what asks the queue for the retry */
async function alert_ops(p: IPaypalOrderCapturePayload, e: unknown) {
  try {
    await fiat_monitor.send_alert({
      type: "ERROR",
      from: "q-handler/paypal-order-capture",
      title: "PayPal fallback capture failing",
      body: [
        `order ${p.order_id}, donation ${p.don_id}: ${e instanceof Error ? e.message : String(e)}`,
        "the donor approved and left. the queue retries the capture, then drops it to the DLQ with the order uncaptured.",
      ].join("\n"),
    });
  } catch (alert_err) {
    report_degraded(alert_err, { order_id: p.order_id, don_id: p.don_id });
  }
}

/** why nothing was captured: the order is gone, or the payer's funding was
 * refused with paypal's issue */
export type CaptureRefusal =
  | { kind: "order_dead" }
  | { kind: "funding_refused"; issue: string };

/** captures an order paypal still shows APPROVED, under the browser's request
 * id. a refused order still shows it, so a caller that must not try one again
 * checks its donation first. an order it captures, one already captured and
 * one paypal shows neither APPROVED nor VOIDED return nothing; one gone
 * (expired or voided)
 * returns `order_dead`, a refused funding source is reported and returns
 * paypal's issue, and any other failure throws */
export async function capture_if_approved({
  order_id,
  don_id,
}: Pick<IPaypalOrderCapturePayload, "order_id" | "don_id">): Promise<
  CaptureRefusal | undefined
> {
  const order = await paypal.get_order(order_id).catch((e: unknown) => {
    // expired or voided since: there is nothing left to capture. only the
    // lookup's own 404 says so: a 404 from the access-token call before it
    // is a misconfiguration, and throwing keeps the order retryable
    if (
      e instanceof PayPalApiError &&
      e.http_status === 404 &&
      e.op === "get order"
    )
      return null;
    throw e;
  });
  if (!order || order.status === "VOIDED") return { kind: "order_dead" };
  if (order.status !== "APPROVED") return;

  try {
    await paypal.capture_order(order_id, `capture-${order_id}`);
  } catch (e) {
    if (!(e instanceof PayPalApiError) || e.http_status !== 422) throw e;
    const issues = issues_of(e);
    if (issues.includes("ORDER_ALREADY_CAPTURED")) return;
    const refused = issues.find((i) => PAYPAL_FUNDING_REFUSED.has(i));
    if (!refused) throw e;
    // the webhook also marks a partner's payment failed; a checkout order's
    // refusal is only reported
    report_degraded(e, { order_id, don_id, issue: refused });
    return { kind: "funding_refused", issue: refused };
  }
}

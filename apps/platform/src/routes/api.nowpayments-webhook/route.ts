import crypto from "node:crypto";
import { type IDonation, reversed_statuses } from "@/donations";
import { report_resp } from "@/errors/report";
import type { NP } from "@/nowpayments/types";
import { msg } from "@/queue";
import type { Alert } from "@/slack";
import { stage } from "$/env";
import { nowpayments_ipn_secret } from "$/env-site";
import { enqueue } from "$/kit/queue";
import {
  donation_get,
  donation_hold_mark,
  settle_state_of,
} from "$/pg/queries/donation";
import type { Route } from "./+types/route";
import { alert } from "./handlers/alert";
import { handle_confirming } from "./handlers/confirming";
import { handle_failed } from "./handlers/failed";
import { log_ipn, ref_of } from "./handlers/payment";
import { handle_refund } from "./handlers/refund";
import { handle_repeat } from "./handlers/repeat";
import { handle_settled } from "./handlers/settled";
import { transition } from "./handlers/status";
import { write_on } from "./handlers/write";

// mirrors the official sdk's `sortObjectDeep`: default code-unit `.sort()`, into
// objects and arrays. the docs' prose `JSON.stringify(p, Object.keys(p).sort())`
// is wrong — a replacer array drops every nested key not also top-level.
const sort_deep = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sort_deep);
  if (value && typeof value === "object" && value.constructor === Object) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sort_deep((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
};

const is_signed = (payload: unknown, sig: string, secret: string): boolean => {
  const expected = Buffer.from(
    crypto
      .createHmac("sha512", secret)
      .update(JSON.stringify(sort_deep(payload)))
      .digest("hex"),
    "hex"
  );
  const actual = Buffer.from(sig.trim(), "hex");
  return (
    expected.length === actual.length &&
    crypto.timingSafeEqual(expected, actual)
  );
};

export async function action({ request }: Route.ActionArgs) {
  const sig = request.headers.get("x-nowpayments-sig");
  if (!sig) return new Response("invalid request", { status: 400 });

  const body = await request.text();

  // a body that isn't json is permanent — redelivery cannot make it parse — so
  // it answers 400 like the two branches around it rather than a 5xx.
  // nowpayments documents only that the callback "must return a 200 OK"; a 500
  // is assumed failed and redelivered, and nothing in their docs deactivates an
  // ipn over repeated 4xx — which is the one way answering 400 here would cost
  // us the webhook.
  //
  // unreported for the same reason the signature mismatch below is: the
  // signature is computed over the *parsed* payload, so this runs before
  // anything has proved the caller holds the ipn secret, and an anonymous
  // request must not be able to page the team. logged, so a genuine change in
  // what nowpayments sends is still visible as a rate.
  let payment: NP.PaymentPayload;
  try {
    payment = JSON.parse(body || "{}");
  } catch {
    console.warn({
      event: "nowpayments_webhook_unparseable",
      provider: "nowpayments",
    });
    return new Response("invalid request", { status: 400 });
  }

  try {
    if (!is_signed(payment, sig, nowpayments_ipn_secret)) {
      return new Response("invalid request", { status: 400 });
    }
    await dispatch(payment);
    // the body never echoes a donation — the record carries donor details
    return new Response("ok");
  } catch (err) {
    return report_resp(err, "Unknown error occurred");
  }
}

const carries_amount = new Set<NP.Payment.Status>([
  "confirming",
  "finished",
  "partially_paid",
]);

const ORDER = { repeat: false };

const is_closed = (d: IDonation): boolean =>
  d.status === "settled" ||
  (reversed_statuses as readonly string[]).includes(d.status);

const upper = (code: string | null | undefined) =>
  code ? code.toUpperCase() : "?";

const amounts = (p: NP.PaymentPayload) =>
  `paid:${p.actually_paid} ${upper(p.pay_currency)} outcome:${p.outcome_amount} ${upper(p.outcome_currency)}`;

interface INotice {
  /** the queue's dedupe key — a redelivery inside its window posts nothing */
  key: string;
  alert: Omit<Alert, "from">;
}

/**
 * one per payment and status: the hold is usually marked at `confirming`,
 * whose amounts are not yet final, so the final status sends its own
 */
const held_notice = (
  p: NP.PaymentPayload,
  prior: IDonation,
  ref: string
): INotice => {
  const provisional = p.payment_status === "confirming";
  return {
    key: `nowpayments-hold_${p.payment_id}_${p.payment_status}`,
    alert: {
      title: provisional
        ? "Deposit in another asset held"
        : `Held deposit in another asset ${p.payment_status}`,
      type: "ERROR",
      body:
        `${ref} ${amounts(p)} order:${prior.currency}. ` +
        (provisional
          ? "Amounts are provisional while confirming; a final notice follows. "
          : "Final amounts. ") +
        "Ipns never settle a held donation, a later finished for this payment included: " +
        "reconcile by hand against the NOWPayments dashboard, then settle or refund the donation " +
        "(open holds: donations where held_at is set and status isn't settled).",
    },
  };
};

const closed_notice = (
  p: NP.PaymentPayload,
  prior: IDonation,
  ref: string
): INotice => ({
  key: `nowpayments-closed-asset_${p.payment_id}`,
  alert: {
    title: "Deposit in another asset on a closed donation",
    type: "ERROR",
    body: `${ref} prior:${prior.status} ${p.payment_status} ${amounts(p)}`,
  },
});

/** queued, not posted: the queue retries a refused slack post */
const notify = ({ key, alert }: INotice) =>
  enqueue(
    msg("fiat-notice", {
      id: key,
      alert: { from: `nowpayments-webhook-${stage}`, ...alert },
    })
  );

async function dispatch(payment: NP.PaymentPayload): Promise<void> {
  const status = payment.payment_status;
  const ref = ref_of(payment);

  // dashboard-created payments carry `order_id: null` — nothing of ours to settle
  if (!payment.order_id) return log_ipn(payment, "no order_id");

  const prior = await donation_get(payment.order_id);
  if (!prior) return log_ipn(payment, "donation not found");

  // a wrong-asset deposit reports `actually_paid` in the asset that arrived,
  // which recorded against the order's currency misstates the gift. what a
  // deposit reports back once ops process it in the dashboard is unknown, so
  // no later ipn settles a hold — the mark pages ops to settle it by hand
  if (
    carries_amount.has(status) &&
    payment.pay_currency.toUpperCase() !== prior.currency
  ) {
    log_ipn(payment, "wrong asset held");
    // built before the mark: a body that throws after it commits loses the notice
    const held = held_notice(payment, prior, ref);
    const closed = closed_notice(payment, prior, ref);
    if (await donation_hold_mark(prior.id, payment.pay_currency)) {
      return notify(held);
    }
    // the mark refuses a closed row or one already held. a hold ops already
    // closed by hand needs nothing more
    if (!is_closed(prior)) return notify(held);
    if (!prior.hold) return notify(closed);
    return log_ipn(payment, "wrong asset on a closed hold");
  }

  // ahead of the hold: a repeated deposit in the order's asset is money of its
  // own, recorded as a separate donation that never writes the held order row
  if (payment.parent_payment_id != null) {
    return handle_repeat(payment, prior);
  }

  // a hold is per donation and closes only by hand — any payment on its order
  // settling it would drop the row out of the open-holds query unreconciled
  if (prior.hold) return log_ipn(payment, `held, ${status} not applied`);

  const action = transition(settle_state_of(prior), payment, ORDER);
  switch (action.op) {
    case "ignore":
      return log_ipn(payment, action.why);

    case "record": {
      const now = await write_on(prior.id, payment, ORDER, "record", {
        via_extra: payment.payment_id.toString(),
      });
      return log_ipn(
        payment,
        now.op === "record" ? "waiting" : `waiting, ${now.op}`
      );
    }

    case "confirm": {
      const now = await handle_confirming(payment, prior);
      return log_ipn(
        payment,
        now.op === "confirm" ? "confirming" : `confirming, ${now.op}`
      );
    }

    case "expire": {
      const now = await write_on(
        prior.id,
        payment,
        ORDER,
        "expire",
        { status: "expired" },
        { type: "payment.expired", reason: "deposit_expired" }
      );
      return log_ipn(
        payment,
        now.op === "expire" ? "expired" : `expired, ${now.op}`
      );
    }

    case "fail": {
      const now = await handle_failed(payment, prior);
      return log_ipn(
        payment,
        now.op === "fail" ? "failed" : `failed, ${now.op}`
      );
    }

    case "refund": {
      const now = await handle_refund(prior, payment, ORDER);
      if (now.op !== "refund") return log_ipn(payment, `refunded, ${now.op}`);
      log_ipn(payment, `refunded prior:${prior.status}`);
      // a settled donation already sent its receipt
      if (now.was_settled) {
        await alert({ title: "Settled donation refunded", body: ref });
      }
      return;
    }

    case "settle":
    case "duplicate":
    case "refuse":
      return settle(payment, prior, ref);

    default:
      action satisfies never;
  }
}

async function settle(
  payment: NP.PaymentPayload,
  prior: IDonation,
  ref: string
): Promise<void> {
  const res = await handle_settled(payment, prior);
  switch (res.op) {
    case "duplicate":
      return log_ipn(payment, "already settled");
    case "ignored":
      return log_ipn(payment, res.why);
    case "refused":
      log_ipn(payment, `settle refused prior:${prior.status}`);
      // funds arrived for a donation we no longer consider open
      await alert({
        title: "Payment settled on a closed donation",
        type: "ERROR",
        body: `${ref} prior:${prior.status}`,
      });
      return;
    case "settled": {
      log_ipn(payment, "settled");
      const partial = payment.payment_status === "partially_paid";
      const title = partial
        ? "Donation settled (partially paid)"
        : "Donation settled";
      const body = partial
        ? `${ref} paid:${payment.actually_paid} of ${payment.pay_amount} ${payment.pay_currency.toUpperCase()}`
        : ref;
      await alert({
        title: res.late ? `${title} late, over ${prior.status}` : title,
        body,
        fields: [
          {
            name: "outcome",
            value: `${payment.outcome_amount} ${payment.outcome_currency.toUpperCase()}`,
          },
        ],
      });
      return;
    }
    default:
      res satisfies never;
  }
}

import {
  calc_donation_settle,
  type IDonation,
  is_reversed,
  settle_msgs,
} from "@/donations";
import { amnt_sum } from "@/donations/helpers";
import type { NP } from "@/nowpayments/types";
import { nowpayments } from "$/env";
import { enqueue } from "$/kit/queue";
import { push_events } from "$/partner/events";
import { settle_repeat } from "$/partner/payment-events";
import { coin_str } from "$/partner/payment-read";
import { donation_has_dists } from "$/pg/queries/dist";
import {
  donation_by_sttl_id,
  donation_put_once,
  settle_state_of,
} from "$/pg/queries/donation";
import { alert, alert_all } from "./alert";
import { paid_amount, ref_of, to_settlement } from "./payment";
import { settle_rates } from "./rates";
import { handle_refund } from "./refund";
import { settle_upusd } from "./settled";
import { transition } from "./status";

const REPEAT = { repeat: true };

/**
 * a payment carrying `parent_payment_id` is another deposit to the order's
 * address, sent with the parent's `order_id`. it never writes the order row —
 * that row is the parent payment's — and settles as a donation of its own,
 * cloned from the order and keyed by its own payment id.
 */
export async function handle_repeat(
  payment: NP.PaymentPayload,
  order: IDonation
): Promise<void> {
  const ref = ref_of(payment);
  const log = (msg: string) =>
    console.info(`nowpayments-webhook: repeated deposit ${msg} ${ref}`);
  const sttl_id = payment.payment_id.toString();

  // a clone's enqueue sits after its commit, so a delivery can leave some or
  // all of its messages unsent; a redelivery re-sends the receipt, absorbed by
  // its send claim. the dist goes only while the clone has no dist row: a
  // fund's split is recomputed on each run, so a member activated in between
  // would get a share the first run didn't count.
  // a clone re-read after a lost put never passed `transition`, so it can be
  // one a refund reversed — re-sending would dist and receipt refunded money
  const requeue = async (own: IDonation | undefined) => {
    if (!own?.settlement) throw new Error(`clone ${sttl_id} not found`);
    if (is_reversed(own.status)) return log(`reversed prior:${own.status}`);
    const distributed = await donation_has_dists(own.id);
    const msgs = settle_msgs(
      { ...own, settlement: own.settlement },
      { match: false }
    ).filter((m) => !(distributed && m.id === "don-sttl-dist"));
    await enqueue(...msgs);
    log("already settled");
  };

  const own = await donation_by_sttl_id(sttl_id);
  const action = transition(own ? settle_state_of(own) : null, payment, REPEAT);

  switch (action.op) {
    case "ignore":
      log(action.why);
      if (action.alert) {
        await alert({
          title: `Repeated deposit ${payment.payment_status}`,
          body: ref,
        });
      }
      return;

    case "duplicate":
      return requeue(own);

    case "refuse":
      log(`settle refused prior:${own?.status}`);
      await alert({
        title: "Repeated deposit settled on a closed donation",
        type: "ERROR",
        body: `${ref} donation:${own?.id}`,
      });
      return;

    case "refund": {
      if (!own) throw new Error(`clone ${sttl_id} not found`);
      const now = await handle_refund(own, payment, REPEAT);
      if (now.op !== "refund")
        return log(`refund lost the row lock: ${now.op}`);
      if (now.was_settled) {
        await alert({
          title: "Settled repeated deposit refunded",
          body: `${ref} donation:${own.id}`,
        });
      }
      return;
    }

    case "settle": {
      const rates = await settle_rates(payment);
      // the order's rate when the coin has none now, as the order's own settle
      const rate = await settle_upusd(payment, order);
      const sttl = to_settlement(payment, rates, new Date().toISOString());
      await alert_all(sttl.warnings);

      const amount = paid_amount(payment, order, nowpayments.is_sandbox);
      const result = calc_donation_settle({
        kind: "redeposit",
        order_id: order.id,
        prior: { ...order, amount, upusd: rate.upusd, via_extra: sttl_id },
        settlement: sttl.value,
        new_id: crypto.randomUUID(),
      });
      if (result.op !== "put") {
        throw new Error(`unexpected ${result.op} for nowpayments redeposit`);
      }

      // a partner's gift gets the clone as a payment of its own, with it
      const coin = amnt_sum(amount);
      const put = await donation_put_once(result.row, (tx) =>
        settle_repeat(tx, {
          donation_id: result.row.id,
          repeat_of: order.id,
          coin: order.currency,
          coin_amount: coin_str(coin),
          usd: coin / rate.upusd,
          valued_by: rate.valued_by,
        })
      );
      // null: a concurrent delivery cloned it first
      if (!put) return requeue(await donation_by_sttl_id(sttl_id));
      const row = put.row;

      await push_events(put.also ?? []);
      await enqueue(...result.msgs);
      await alert({
        title: "Repeated deposit settled",
        body: `${ref} donation:${row.id}`,
        fields: [
          {
            name: "outcome",
            value: `${payment.outcome_amount} ${payment.outcome_currency.toUpperCase()}`,
          },
        ],
      });
      return;
    }

    case "record":
    case "confirm":
    case "expire":
    case "fail":
      throw new Error(`unexpected ${action.op} for a repeated deposit`);

    default:
      action satisfies never;
  }
}

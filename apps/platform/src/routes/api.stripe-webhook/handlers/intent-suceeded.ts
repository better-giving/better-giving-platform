import { fromUnixTime } from "date-fns";
import type Stripe from "stripe";
import {
  calc_donation_settle,
  type IDonationSettled,
  type ISettlement,
  is_reversed,
  type SettleInputs,
  settle_msgs,
} from "@/donations";
import { charged_amount } from "@/donations/helpers";
import { report_error } from "@/errors/report";
import { from_stripe_amount, str_id } from "@/helpers/stripe";
import type { IMetadata } from "@/stripe";
import { enqueue } from "$/kit/queue";
import { stripe } from "$/kit/stripe";
import { push_events } from "$/partner/events";
import { emit_payment_event } from "$/partner/payment-events";
import { collection_upusd, recurring_charged } from "$/partner/recurring";
import { db } from "$/pg/db";
import {
  donation_by_sttl_id,
  donation_put,
  donation_update,
} from "$/pg/queries/donation";
import { payment_method } from "../helpers/payment-method";
import { settled_fn } from "../helpers/settled";

export async function handle_intent_succeeded({
  object: intent,
}: Stripe.PaymentIntentSucceededEvent.Data) {
  // the PaymentIntent event has no expandable field, so the PaymentMethod is queried for
  // fetch settled amount and fee
  const [{ fee, net, paid_at }, pm] = await Promise.all([
    settled_fn(intent.id),
    payment_method(str_id(intent.payment_method)),
  ]);

  // the charge's own time, not the PaymentIntent's. checkout writes the
  // donation row before the donor pays, and `intent.created` is that same
  // moment; the terms date a gift when payment is authorized
  const settlement: ISettlement = {
    date: fromUnixTime(paid_at).toISOString(),
    fee,
    net,
    currency: "USD",
    id: intent.id,
  };
  const via = `stripe:${pm}`;

  const inv_ctx = is_onetime(intent.metadata)
    ? {
        order_id: intent.metadata.order_id,
        subs_id: null,
        date: settlement.date,
        next_charge_at: null,
      }
    : await invoice_ctx(intent.id);

  const written = await db.transaction(async (tx) => {
    // donation_update inside the tx acquires a row-level write lock on the
    // order row. it does not decide anything on its own — the branch below
    // reads prior.settlement, which a redelivery always finds set — but it is
    // what serializes concurrent deliveries so the guard that follows reads a
    // committed settlement instead of racing on a stale snapshot.
    const prior = await donation_update(tx, inv_ctx.order_id, { via });

    // stripe delivers at-least-once — it retries on the 503 this route answers
    // while a balance txn is still settling, and an operator can redeliver by
    // hand. the settlement carries the intent id, so an existing one is the
    // record that this charge was already settled. without this the rebill
    // branch mints a second donation on every redelivery, and with it a second
    // dist, npo credit, payout and receipt.
    const settled = await donation_by_sttl_id(settlement.id, tx);
    if (settled) {
      const row = settled as IDonationSettled;
      // the settling delivery's event write may have been lost. the replay
      // writes it, and the dedupe key makes the repeat free when it was not.
      // ahead of the reversal check: a collection a refund reversed since was
      // still charged, and its refund is no news to a site never told of it
      const replayed = inv_ctx.subs_id
        ? await recurring_charged(
            tx,
            {
              order_id: inv_ctx.order_id,
              donation_id: row.id,
              next_charge_at: inv_ctx.next_charge_at,
            },
            true
          )
        : null;

      // the write is done, but the enqueue below is not part of it: a qstash
      // 5xx or a function timeout between the commit and the loop leaves a
      // settled donation with no dist row, no npo credit, no payout and no
      // receipt. the redelivery is the only thing left that can send them, so
      // it recomputes them rather than bailing. a duplicate costs nothing —
      // dist is absorbed by unique(donation_id,to_id), the match event by its
      // unique donation_id, the receipt by its send claim.
      //
      // unless a refund reversed it in the meantime: the settle path below
      // refuses to write over a reversed donation, and recomputing its msgs
      // here would walk around that guard — a dist and a receipt for money the
      // donor already got back. `settled` is the row this charge actually
      // settled (the clone on a rebill), so its own status is the one that
      // decides.
      if (is_reversed(settled.status)) {
        return {
          row,
          msgs: [],
          reversed: true,
          recovered: true,
          events: replayed?.msgs ?? [],
          lost: replayed?.lost ?? false,
        };
      }

      // the settlement living on the order row means this was the charge that
      // opened the donation; on any other row it is a rebill clone, which is
      // excluded from employer matching.
      const opened_it = row.id === inv_ctx.order_id;
      const charged = replayed ?? {
        msgs: opened_it
          ? await emit_payment_event(tx, {
              donation_id: row.id,
              type: "payment.settled",
            })
          : [],
        lost: false,
      };
      return {
        row,
        msgs: settle_msgs(row, { match: opened_it }),
        reversed: false,
        recovered: true,
        events: charged.msgs,
        lost: charged.lost,
      };
    }

    const inputs: SettleInputs = !inv_ctx.subs_id
      ? { kind: "one-time", order_id: inv_ctx.order_id, prior, settlement, via }
      : !prior.settlement
        ? {
            kind: "first-recurring",
            order_id: inv_ctx.order_id,
            prior,
            settlement: { ...settlement, date: inv_ctx.date },
            subs_id: inv_ctx.subs_id,
            via,
          }
        : {
            kind: "rebill",
            order_id: inv_ctx.order_id,
            prior: prior as IDonationSettled,
            amount: charged_amount(
              prior.amount,
              from_stripe_amount(intent.amount_received, intent.currency),
              prior.currency
            ),
            upusd: await collection_upusd(tx, prior),
            settlement: { ...settlement, date: inv_ctx.date },
            subs_id: inv_ctx.subs_id,
            via,
            new_id: crypto.randomUUID(),
          };

    const result = calc_donation_settle(inputs);
    // the donation this intent would settle was already reversed by a refund
    if (result.op === "noop") return null;

    const row =
      result.op === "update"
        ? await donation_update(tx, result.order_id, result.patch)
        : await donation_put(tx, result.row);
    // last in the transaction: it takes the partner tenant's event lock. a
    // recurring collection is a `recurring.charged`, never a payment.settled
    const charged =
      inputs.kind === "one-time"
        ? {
            msgs: await emit_payment_event(tx, {
              donation_id: row.id,
              type: "payment.settled",
            }),
            lost: false,
          }
        : await recurring_charged(tx, {
            order_id: inputs.order_id,
            donation_id: row.id,
            next_charge_at: inv_ctx.next_charge_at,
          });
    return {
      row,
      msgs: result.msgs,
      reversed: false,
      recovered: false,
      events: charged.msgs,
      lost: charged.lost,
    };
  });

  // an event landing on a donation a refund already reversed. nothing is
  // settled and nothing is queued (only a recurring.charged its settle lost
  // is written), and route.ts still answers 200 — stripe keeps redelivering
  // anything else. worth seeing: money cleared at stripe against a donation
  // we consider returned.
  const report_reversed = () =>
    report_error(
      new Error(`settle event on a reversed donation: ${intent.id}`),
      { order_id: inv_ctx.order_id, intent_id: intent.id }
    );
  if (!written) {
    report_reversed();
    return { id: inv_ctx.order_id };
  }

  // first: push_events never throws, and an enqueue that does must not hold
  // a committed event back for the retry sweep
  await push_events(written.events);
  if (!written.reversed) await enqueue(...written.msgs);
  // the settle stands; the error is for stripe's redelivery, which replays it
  if (written.lost) {
    throw new Error(`recurring.charged for ${written.row.id} was not written`);
  }
  if (written.reversed) {
    report_reversed();
    return { id: inv_ctx.order_id };
  }

  if (written.recovered) {
    // the settle itself is fine — this reports that a delivery landed on an
    // intent an earlier one had already settled, so the msgs were recomputed
    // and handed to qstash a second time.
    //
    // handed over, not necessarily delivered: `enqueue` dedupes on a key
    // derived from the donation id, and qstash drops a repeat inside its ~10
    // minute window. that drop is the right outcome — a recovery that fast
    // means the first enqueue landed and only the handler failed, so qstash
    // already holds the message. past the window they go out again and the
    // duplicates are absorbed downstream. so this says what was recomputed,
    // not what was sent.
    report_error(
      new Error(`settle redelivered for already-settled intent: ${intent.id}`),
      { donation_id: written.row.id, intent_id: intent.id }
    );
    return { id: written.row.id };
  }

  console.info(`donation settled: ${written.row.id}`);
  return { id: written.row.id };
}

async function invoice_ctx(intent_id: string) {
  const { data: ips } = await stripe.invoicePayments.list({
    payment: { payment_intent: intent_id, type: "payment_intent" },
    expand: ["data.invoice"],
  });
  const inv = ips[0]?.invoice;
  if (!inv || typeof inv === "string" || inv.deleted)
    throw new Error("missing invoice for intent");

  const subs_details = inv.parent?.subscription_details;
  if (!subs_details?.metadata) throw new Error("missing subs metadata");
  const { order_id } = subs_details.metadata;
  const subs_id =
    typeof subs_details.subscription === "string"
      ? subs_details.subscription
      : subs_details.subscription?.id;
  if (!subs_id) throw new Error("missing subscription id on recurring invoice");

  // the end of the period this invoice pays for is when the next one bills
  const period_end = inv.lines?.data[0]?.period.end;
  return {
    order_id,
    subs_id,
    date: fromUnixTime(inv.created).toISOString(),
    next_charge_at: period_end ? fromUnixTime(period_end).toISOString() : null,
  };
}

function is_onetime(metadata: any): metadata is IMetadata {
  return Object.keys(metadata).length > 0;
}

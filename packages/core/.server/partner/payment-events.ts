import { and, eq, inArray } from "drizzle-orm";
import type { IMsg } from "@/queue/types";
import { sent_fields } from "../payouts/sent-figures";
import type { DbOrTx } from "../pg/queries/helpers";
import { dists } from "../pg/schema/dist";
import {
  type IPartnerArrival,
  partner_events,
  partner_payments,
} from "../pg/schema/partner";
import { settlements } from "../pg/schema/payout";
import {
  emit_event,
  guarded,
  restate_amount,
  whole_of,
  write_event,
} from "./events";
import { payment_of, REPEAT } from "./payment-read";
import { no_parts, reversal_parts } from "./reversal-parts";

/** the nonprofit and gift a donation was made for, when a partner site made it */
async function partner_of(tx: DbOrTx, donation_id: string) {
  const [row] = await tx
    .select({
      npo_id: partner_payments.npo_id,
      amount: partner_payments.amount,
      currency: partner_payments.currency,
    })
    .from(partner_payments)
    .where(eq(partner_payments.donation_id, donation_id));
  return row ?? null;
}

/** whether a partner site asked for this donation through `POST /payments` */
export const is_partner_donation = async (tx: DbOrTx, donation_id: string) =>
  (await partner_of(tx, donation_id)) !== null;

export type PaymentEvent =
  | "payment.settled"
  | "payment.failed"
  | "payment.expired";

const STATUS_OF: Record<PaymentEvent, "succeeded" | "failed" | "cancelled"> = {
  "payment.settled": "succeeded",
  "payment.failed": "failed",
  "payment.expired": "cancelled",
};

/**
 * writes a payment event for a donation a partner site asked for, in the
 * transaction that changed it. a donation that is not a partner's writes
 * nothing, and neither does a repeat of the same event. returns the pushes to
 * send after the commit; it never throws
 */
export async function emit_payment_event(
  tx: DbOrTx,
  a: { donation_id: string; type: PaymentEvent; reason?: string }
): Promise<IMsg[]> {
  return guarded(tx, async (tx) => {
    const p = await partner_of(tx, a.donation_id);
    if (!p) return [];
    const body = await payment_of(tx, p.npo_id, a.donation_id);
    if (!body) return [];
    return emit_event(tx, {
      npo_id: p.npo_id,
      type: a.type,
      dedupe_key: `${a.type}:${a.donation_id}`,
      data: {
        ...body,
        // the event states the outcome it reports, whatever the row has
        // moved to since
        status: STATUS_OF[a.type],
        ...(a.reason ? { reason: a.reason } : {}),
      },
    });
  });
}

/** what moved the nonprofit's share of a payment after it settled */
export type ShareChange =
  | "distributed"
  | "transferred"
  | "rebooked"
  | "repaid"
  | "not_sent";

/**
 * writes `payment.updated` when the nonprofit's share of a partner's payment
 * changed: it was distributed (`allocation` or `stripe_payout` appear), its
 * Stripe transfer was made, a refused transfer rebooked it pooled, a kept
 * routed share was repaid, or a routed share past the sending window became
 * `not_sent`. the data is the payment as `GET /payments/{id}` reads it in this
 * transaction. a share of another nonprofit, a donation no partner made, a
 * `repaid` or `not_sent` change whose payment does not read that state, and a
 * repeat of the same change write nothing. returns the pushes to send after
 * the commit; it never throws
 */
export async function emit_payment_updated(
  tx: DbOrTx,
  a: { donation_id: string; npo_id: number; change: ShareChange }
): Promise<IMsg[]> {
  return guarded(tx, async (tx) => {
    const p = await partner_of(tx, a.donation_id);
    if (!p || p.npo_id !== a.npo_id) return [];
    const body = await payment_of(tx, p.npo_id, a.donation_id);
    if (!body) return [];
    if (
      (a.change === "repaid" || a.change === "not_sent") &&
      body.stripe_payout !== a.change
    ) {
      return [];
    }
    return emit_event(tx, {
      npo_id: p.npo_id,
      type: "payment.updated",
      dedupe_key: `payment.updated:${a.change}:${a.donation_id}`,
      data: body,
    });
  });
}

export interface IArrivalArgs {
  donation_id: string;
  coin: string;
  coin_amount: string;
  /** what arrived, in usd major units, at the rate `valued_by` names */
  usd: number;
  valued_by: IPartnerArrival["valued_by"];
}

/** a partner's crypto deposit settled: its arrival, the four parts restated
 * at its value, then `payment.settled`, in the settle's transaction. a
 * donation no partner made writes nothing */
export async function settle_arrival(
  tx: DbOrTx,
  a: IArrivalArgs
): Promise<IMsg[]> {
  const p = await partner_of(tx, a.donation_id);
  if (!p) return [];
  const arrival: IPartnerArrival = {
    coin: a.coin,
    coin_amount: a.coin_amount,
    valued_by: a.valued_by,
    repeat_of: null,
    amount: restate_amount(p.amount, Math.round(a.usd * 100)),
  };
  await tx
    .update(partner_payments)
    .set({ arrival })
    .where(eq(partner_payments.donation_id, a.donation_id));
  return emit_payment_event(tx, {
    donation_id: a.donation_id,
    type: "payment.settled",
  });
}

/** a second deposit to a partner payment's address settled as a donation of
 * its own (`donation_id`): it becomes a payment of its own under the same
 * gift, naming the first in `repeat_of`. a repeat of this write changes nothing */
export async function settle_repeat(
  tx: DbOrTx,
  a: IArrivalArgs & { repeat_of: string }
): Promise<IMsg[]> {
  const [first] = await tx
    .select()
    .from(partner_payments)
    .where(eq(partner_payments.donation_id, a.repeat_of));
  if (!first) return [];
  const amount = restate_amount(first.amount, Math.round(a.usd * 100));
  await tx
    .insert(partner_payments)
    .values({
      npo_id: first.npo_id,
      gift_id: `${first.gift_id}${REPEAT}${a.donation_id}`,
      fingerprint: first.fingerprint,
      method: first.method,
      currency: first.currency,
      amount,
      attribution: first.attribution,
      contribution_row: first.contribution_row,
      gift_url: first.gift_url,
      donation_id: a.donation_id,
      response: {
        id: a.donation_id,
        client: { provider: "crypto", token: a.donation_id },
      },
      arrival: {
        coin: a.coin,
        coin_amount: a.coin_amount,
        valued_by: a.valued_by,
        repeat_of: a.repeat_of,
        amount,
      },
    })
    .onConflictDoNothing();
  return emit_payment_event(tx, {
    donation_id: a.donation_id,
    type: "payment.settled",
  });
}

export type ReversalKind =
  | "refund"
  | "refund_failed"
  | "dispute_opened"
  | "dispute_won"
  | "dispute_lost"
  | "nothing_moved";

type ReversalEvent =
  | "payment.refunded"
  | "payment.refund_failed"
  | "payment.disputed"
  | "payment.dispute_closed";

export interface IReversalArgs {
  donation_id: string;
  type: ReversalEvent;
  kind: ReversalKind;
  /** the reversal's id: the processor's refund or dispute id, so a dispute's
   * opening and its close read back under one id */
  ref: string;
  /** names this change, so a repeated delivery of it writes nothing. defaults
   * to the type and ref */
  dedupe?: string;
  /** its part of the charge; the whole charge when absent */
  share?: number;
  occurred_at?: string;
  reason?: string;
  respond_by?: string;
  /** writes nothing when the parts come to this total, in minor units */
  unless_total?: number;
}

/** a reversal event for a partner donation, last in the caller's transaction:
 * what `share` of the charge takes of the payment as it settled
 * (`reversal_parts`). a reversal that takes none of the gift or its fee cover
 * moves nothing on the site, and says so. a donation that is not a partner's
 * writes nothing, and it never throws */
export const emit_reversal_event = (
  tx: DbOrTx,
  a: IReversalArgs
): Promise<IMsg[]> => guarded(tx, (tx) => reversal_event(tx, a, emit_event));

/** `emit_reversal_event` for events that are told together or not at all: one
 * that can't be written throws */
export const write_reversal_event = (
  tx: DbOrTx,
  a: IReversalArgs
): Promise<IMsg[]> => reversal_event(tx, a, write_event);

async function reversal_event(
  tx: DbOrTx,
  a: IReversalArgs,
  write: typeof emit_event
): Promise<IMsg[]> {
  const p = await partner_of(tx, a.donation_id);
  if (!p) return [];
  const pay = await payment_of(tx, p.npo_id, a.donation_id);
  if (!pay) return [];
  // a close that moved nothing states no part of the payment
  const { amount, amount_usd } =
    a.kind === "nothing_moved"
      ? no_parts()
      : await reversal_parts(tx, {
          npo_id: p.npo_id,
          donation_id: a.donation_id,
          ref: a.ref,
          share: a.share ?? 1,
          undone: a.kind === "refund_failed" || a.kind === "dispute_won",
          whole: { amount: pay.amount, amount_usd: pay.amount_usd },
        });
  if (whole_of(amount) === a.unless_total) return [];
  const moved = amount.gift + amount.gift_fee_cover > 0;
  // loaded on use: recurring.ts reaches the env-built db client at import,
  // which this file's importers must not need
  const { charged_before_reversal } = await import("./recurring");
  const charged = await charged_before_reversal(tx, a.donation_id);
  const reversal = await write(tx, {
    npo_id: p.npo_id,
    type: a.type,
    dedupe_key: a.dedupe ?? `${a.type}:${a.ref}`,
    ref: a.ref,
    data: {
      id: a.ref,
      payment_id: a.donation_id,
      gift_id: pay.gift_id,
      kind: moved ? a.kind : "nothing_moved",
      amount,
      currency: pay.currency,
      amount_usd,
      occurred_at: a.occurred_at ?? new Date().toISOString(),
      ...(a.reason ? { reason: a.reason } : {}),
      ...(a.respond_by ? { respond_by: a.respond_by } : {}),
    },
  });
  return [...charged, ...reversal];
}

const usd_minor = (usd: number) => Math.round(usd * 100);

/** the partner payments among a payout's sources, for its informational
 * `payment_ids` (they need not sum to the grant: allocations, savings, fees).
 * a source is the id of the distribution a payout paid out, so each reaches
 * its donation through `dists` */
export async function partner_payment_ids(
  tx: DbOrTx,
  npo_id: number,
  sources: string[]
): Promise<string[]> {
  if (sources.length === 0) return [];
  const rows = await tx
    .selectDistinct({ id: partner_payments.donation_id })
    .from(dists)
    .innerJoin(
      partner_payments,
      eq(partner_payments.donation_id, dists.donation_id)
    )
    .where(
      and(eq(partner_payments.npo_id, npo_id), inArray(dists.id, sources))
    );
  return rows.flatMap((r) => (r.id ? [r.id] : []));
}

/** `partner_payment_ids` for several payouts in one read: each payout's
 * sources in, its partner payments out under the same key, in id order */
export async function partner_payment_ids_by_run(
  tx: DbOrTx,
  npo_id: number,
  runs: Map<string, string[]>
): Promise<Map<string, string[]>> {
  const sources = [...new Set([...runs.values()].flat())];
  const rows = sources.length
    ? await tx
        .selectDistinct({
          source: dists.id,
          id: partner_payments.donation_id,
        })
        .from(dists)
        .innerJoin(
          partner_payments,
          eq(partner_payments.donation_id, dists.donation_id)
        )
        .where(
          and(eq(partner_payments.npo_id, npo_id), inArray(dists.id, sources))
        )
    : [];
  const of_source = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.id) continue;
    of_source.set(r.source, [...(of_source.get(r.source) ?? []), r.id]);
  }
  return new Map(
    [...runs].map(([run, s]) => [
      run,
      [...new Set(s.flatMap((x) => of_source.get(x) ?? []))].sort(),
    ])
  );
}

/** `payout.settled`: the run's grant went out. the amount is the grant, as
 * integer minor units; `sources` are the run's source ids. what the provider
 * sent and its fee are read off the settlement, so a rebuilt event says what
 * the live one did. a nonprofit with no tenant writes nothing, and a repeat
 * writes none */
export async function emit_payout_settled(
  tx: DbOrTx,
  a: {
    npo_id: number;
    payout_id: string;
    amount_usd: number;
    settled_at: string;
    sources: string[];
  }
): Promise<IMsg[]> {
  return guarded(tx, async (tx) => {
    const [figures] = await tx
      .select({
        arrived_minor: settlements.arrived_minor,
        arrived_currency: settlements.arrived_currency,
        fee_minor: settlements.fee_minor,
      })
      .from(settlements)
      .where(eq(settlements.id, a.payout_id));
    return await emit_event(tx, {
      npo_id: a.npo_id,
      type: "payout.settled",
      dedupe_key: `payout.settled:${a.payout_id}`,
      data: {
        payout_id: a.payout_id,
        amount: usd_minor(a.amount_usd),
        currency: "USD",
        settled_at: a.settled_at,
        payment_ids: await partner_payment_ids(tx, a.npo_id, a.sources),
        ...sent_fields(figures),
      },
    });
  });
}

/** `payout.returned`: the transfer came back, one event per transfer
 * (`return_id` is this return's own id). the site books income on
 * `payout.settled` only and reverses it here, so a return is sent only for a
 * payout whose settle is on record: one returned before Wise reported it sent
 * never booked anything to reverse */
export async function emit_payout_returned(
  tx: DbOrTx,
  a: {
    npo_id: number;
    payout_id: string;
    return_id: string;
    amount_usd: number;
    returned_at: string;
  }
): Promise<IMsg[]> {
  return guarded(tx, async (tx) => {
    const [settled] = await tx
      .select({ id: partner_events.id })
      .from(partner_events)
      .where(
        and(
          eq(partner_events.npo_id, a.npo_id),
          eq(partner_events.dedupe_key, `payout.settled:${a.payout_id}`)
        )
      );
    if (!settled) return [];
    return await emit_event(tx, {
      npo_id: a.npo_id,
      type: "payout.returned",
      dedupe_key: `payout.returned:${a.return_id}`,
      data: {
        return_id: a.return_id,
        payout_id: a.payout_id,
        amount: usd_minor(a.amount_usd),
        currency: "USD",
        returned_at: a.returned_at,
      },
    });
  });
}

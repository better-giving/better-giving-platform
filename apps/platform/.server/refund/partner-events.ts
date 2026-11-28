import { eq } from "drizzle-orm";
import type { IMsg } from "@/queue/types";
import { guarded } from "../partner/events";
import {
  emit_reversal_event,
  type IReversalArgs,
} from "../partner/payment-events";
import type { DbOrTx } from "../pg/queries/helpers";
import type { ITake } from "../pg/queries/take";
import { partner_payments } from "../pg/schema/partner";

/**
 * a reversal event for a partner gift, sized by `share`, its part of the
 * charge: the whole payment from 1 up. in the caller's transaction, last; a
 * gift that is not a partner's writes nothing. never throws
 */
export async function emit_share_event(
  tx: DbOrTx,
  a: Omit<IReversalArgs, "amount_usd"> & { share: number }
): Promise<IMsg[]> {
  const { share, ...args } = a;
  return guarded(tx, async (tx) => {
    if (share >= 1) return await emit_reversal_event(tx, args);
    const [p] = await tx
      .select({ amount: partner_payments.amount })
      .from(partner_payments)
      .where(eq(partner_payments.donation_id, a.donation_id));
    if (!p) return [];
    const { gift, gift_fee_cover, contribution, contribution_fee_cover } =
      p.amount;
    const whole = gift + gift_fee_cover + contribution + contribution_fee_cover;
    // the payment's own minor units, which `amount_usd` is read back into
    return await emit_reversal_event(tx, {
      ...args,
      amount_usd: (whole * share) / 100,
    });
  });
}

/** the events of what `record_takes` just put on record, from the gift's
 * takes before and after: each refund new to the ledger its own
 * `payment.refunded`, and a chargeback the close of its dispute as lost.
 * `ref` is the event's own refund or chargeback ref */
export async function emit_take_events(
  tx: DbOrTx,
  e: {
    donation_id: string;
    dispute: boolean;
    ref: string;
    before: ITake[];
    after: ITake[];
  }
): Promise<IMsg[]> {
  const known = new Set(e.before.map((t) => t.ref));
  const msgs: IMsg[] = [];
  for (const t of e.after) {
    if (t.kind !== "refund" || t.status !== "active" || known.has(t.ref)) {
      continue;
    }
    msgs.push(
      ...(await emit_share_event(tx, {
        donation_id: e.donation_id,
        type: "payment.refunded",
        kind: "refund",
        ref: t.ref,
        share: t.share,
        occurred_at: t.refunded_at ?? undefined,
      }))
    );
  }
  const chargeback = e.dispute
    ? e.after.find((t) => t.kind === "dispute" && t.chargeback_ref === e.ref)
    : undefined;
  if (chargeback) {
    // the dispute's own id, so the close reads back under its opening's
    const ref = chargeback.dispute_id ?? chargeback.ref;
    msgs.push(
      ...(await emit_share_event(tx, {
        donation_id: e.donation_id,
        type: "payment.dispute_closed",
        kind: "dispute_lost",
        ref,
        dedupe: `payment.dispute_closed:${ref}:lost`,
        share: chargeback.share,
      }))
    );
  }
  return msgs;
}

/** the close of a dispute as its record holds it: a win or a loss is that
 * kind, and a claim accepted (its refund carries the money) or an inquiry
 * closed moved nothing. the dedupe key is the dispute's and its outcome's */
export function emit_dispute_close(
  db: DbOrTx,
  d: {
    id: string;
    donation_id: string;
    status: string;
    share: number | null;
    closed_at: string | null;
  }
): Promise<IMsg[]> {
  const kind =
    d.status === "won"
      ? "dispute_won"
      : d.status === "lost"
        ? "dispute_lost"
        : "nothing_moved";
  return emit_share_event(db, {
    donation_id: d.donation_id,
    type: "payment.dispute_closed",
    kind,
    ref: d.id,
    dedupe: `payment.dispute_closed:${d.id}:${d.status}`,
    share: d.share ?? 1,
    ...(kind === "nothing_moved" ? { reason: d.status } : {}),
    ...(d.closed_at ? { occurred_at: d.closed_at } : {}),
  });
}

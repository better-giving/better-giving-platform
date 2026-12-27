import { and, desc, eq } from "drizzle-orm";
import type { IMsg } from "@/queue/types";
import { guarded, whole_of } from "../partner/events";
import {
  emit_reversal_event,
  write_reversal_event,
} from "../partner/payment-events";
import type { DbOrTx } from "../pg/queries/helpers";
import { type ITake, takes_of } from "../pg/queries/take";
import {
  type IPartnerAmount,
  partner_events,
  partner_payments,
} from "../pg/schema/partner";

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
      ...(await emit_reversal_event(tx, {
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
    msgs.push(
      ...(await emit_dispute_close(tx, {
        // the dispute's own id, so the close reads back under its opening's
        id: chargeback.dispute_id ?? chargeback.ref,
        donation_id: e.donation_id,
        status: "lost",
        share: chargeback.share,
        closed_at: null,
      }))
    );
  }
  return msgs;
}

/** a refund that failed, once its take is undone. a dispute lost beside it was
 * told only what the refund had left, so one that now takes more is told
 * again. they are written together or not at all: the sweep finds the lost ones
 * by the missing `payment.refund_failed` */
export async function emit_refund_failed(
  tx: DbOrTx,
  r: { donation_id: string; ref: string; share: number }
): Promise<IMsg[]> {
  return guarded(tx, async (tx) => {
    const msgs = await write_reversal_event(tx, {
      donation_id: r.donation_id,
      type: "payment.refund_failed",
      kind: "refund_failed",
      ref: r.ref,
      share: r.share,
    });
    for (const t of await takes_of(tx, r.donation_id)) {
      if (t.status !== "active" || !t.chargeback_ref) continue;
      const id = t.dispute_id ?? t.ref;
      const told = await close_told(tx, r.donation_id, id);
      // a loss not told yet is told by its own close, sized without the refund.
      // one whose close is past the 90 days events are kept isn't told again
      if (!told) continue;
      msgs.push(
        ...(await write_reversal_event(tx, {
          donation_id: r.donation_id,
          type: "payment.dispute_closed",
          kind: "dispute_lost",
          ref: id,
          dedupe: `payment.dispute_closed:${id}:lost:${r.ref}`,
          share: t.share,
          occurred_at: told.occurred_at,
          unless_total: whole_of(told.amount),
        }))
      );
    }
    return msgs;
  });
}

/** what the dispute's newest close told the gift's site; null when none is
 * on record */
async function close_told(
  tx: DbOrTx,
  donation_id: string,
  id: string
): Promise<{ amount: IPartnerAmount; occurred_at: string } | null> {
  const [row] = await tx
    .select({ data: partner_events.data })
    .from(partner_events)
    .innerJoin(
      partner_payments,
      eq(partner_payments.npo_id, partner_events.npo_id)
    )
    .where(
      and(
        eq(partner_payments.donation_id, donation_id),
        eq(partner_events.type, "payment.dispute_closed"),
        eq(partner_events.ref, id)
      )
    )
    .orderBy(desc(partner_events.seq))
    .limit(1);
  return row
    ? {
        amount: row.data.amount as IPartnerAmount,
        occurred_at: row.data.occurred_at as string,
      }
    : null;
}

/** the close of a dispute as its record holds it: a win or a loss is that
 * kind, and a claim accepted (its refund carries the money) or an inquiry
 * closed moved nothing, which is told only to a site told the dispute
 * opened. the dedupe key is the dispute's and its outcome's */
export async function emit_dispute_close(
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
  const close = (tx: DbOrTx) =>
    emit_reversal_event(tx, {
      donation_id: d.donation_id,
      type: "payment.dispute_closed",
      kind,
      ref: d.id,
      dedupe: `payment.dispute_closed:${d.id}:${d.status}`,
      share: d.share ?? 1,
      ...(kind === "nothing_moved" ? { reason: d.status } : {}),
      ...(d.closed_at ? { occurred_at: d.closed_at } : {}),
    });
  if (kind !== "nothing_moved") return close(db);
  return guarded(db, async (tx) =>
    (await opening_told(tx, d)) ? await close(tx) : []
  );
}

/** the dispute's `payment.disputed` is on record for the gift's site */
async function opening_told(
  tx: DbOrTx,
  d: { id: string; donation_id: string }
): Promise<boolean> {
  const [told] = await tx
    .select({ id: partner_events.id })
    .from(partner_events)
    .innerJoin(
      partner_payments,
      eq(partner_payments.npo_id, partner_events.npo_id)
    )
    .where(
      and(
        eq(partner_payments.donation_id, d.donation_id),
        eq(partner_events.dedupe_key, `payment.disputed:${d.id}`)
      )
    )
    .limit(1);
  return told !== undefined;
}

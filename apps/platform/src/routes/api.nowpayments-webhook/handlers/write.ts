import type { IDonationUpdate } from "@/donations";
import type { NP } from "@/nowpayments/types";
import { push_events } from "$/partner/events";
import {
  emit_payment_event,
  type PaymentEvent,
} from "$/partner/payment-events";
import { db } from "$/pg/db";
import {
  donation_settle_state_locked,
  donation_update,
} from "$/pg/queries/donation";
import { type Action, transition } from "./status";

/**
 * writes `patch` only if the ipn, re-decided against the row under its lock,
 * still takes `op` — a concurrent delivery may have settled or closed the row
 * since the caller read it. returns the decision made under the lock.
 *
 * `event` is told a partner site's donation in the same write, and pushed
 * after the commit; a delivery that writes nothing tells nothing.
 */
export async function write_on(
  id: string,
  payment: NP.PaymentPayload,
  flags: { repeat: boolean },
  op: Action["op"],
  patch: IDonationUpdate,
  event?: { type: PaymentEvent; reason: string }
): Promise<Action> {
  const { now, events } = await db.transaction(async (tx) => {
    const state = await donation_settle_state_locked(tx, id);
    const now = transition(state ?? null, payment, flags);
    if (now.op !== op) return { now, events: [] };
    await donation_update(tx, id, patch);
    // last in the transaction: it takes the partner tenant's event lock
    const events = event
      ? await emit_payment_event(tx, { donation_id: id, ...event })
      : [];
    return { now, events };
  });
  await push_events(events);
  return now;
}

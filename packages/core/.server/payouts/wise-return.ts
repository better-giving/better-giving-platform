/**
 * a grants run's wise transfer that came back (`funds_refunded`): the npo was
 * never paid, so its books go back to where the run found them, and its
 * payouts wait in `returned` until its grants are no longer held
 * (`./resend-returned`, asked again once the return commits, for an account
 * that changed while the transfer was out). what each record becomes, for a
 * run that claimed payouts P (gross G = payout_total(P)), withheld R it owed
 * and paid Q it was due back (net N = G - R + Q, the settlement's amount and
 * what wise sent):
 *
 * - settlement: `status` 'returned', which ends polling and makes a second
 *   detection change nothing. amount, date and sources stay, so the grants page
 *   still lists it.
 * - payouts of the run still `processing`, `settled` or `bounced`: 'returned'.
 *   `settled_id` and `settled_date` stay, naming the run that returned them.
 *   one moved on any other way (reset by hand, voided) is left as it is and
 *   named to ops.
 * - npo cash: credited payout_total of the payouts this transaction takes back:
 *   the ones it moves to 'returned' and the run's loss-refunded ones, which
 *   is G when nothing moved on. never a figure read off the settlement alone.
 * - owed rows: `unrecover_owed` under the run's ref: each recovery taken back
 *   (the row owes it again) and each due-back payment taken back (the row is
 *   due it again), as entries under `unfunded:<ref>`, which owed history
 *   pairs off with the run's own.
 * - a payout of the run `refunded_loss`, in flight or after it settled (an
 *   older run's, with no `settled_id`, counts when no other settlement lists
 *   it; else the return waits, see `ownership_unclear`): its refund found the
 *   grant gone and recorded the cash share as owed (dist `refund_status`
 *   'loss', donation 'refunded_loss'). the cash is back, so with the credit
 *   above the npo holds it as if the payout
 *   were pending, and `reverse_unfunded_payout_loss` redoes the refund that
 *   way: payout 'refunded'; a dist that can reverse in full takes the cash
 *   share (and any savings share) from the npo's balances, credits the owed
 *   row back under `transfer_unfunded`, and its dist goes 'completed' and its
 *   donation 'refunded'; one that can't (invested, savings short) has its cash
 *   share taken from cash and credited on the owed row as `payout_cancelled`,
 *   the rest still owed.
 * - loss_logs: untouched. a refund from before the owed ledger left a loss log
 *   and no owed row: it is kept, its cash stays credited, and ops is told to
 *   debit it or reverse the loss log.
 * - wise's fee came back with the transfer and was never the npo's.
 *
 * fail closed: when G recomputed from the run's payouts disagrees with what
 * the ledger says the run sent (N + R - Q), nothing is written and ops is
 * told both figures, again on each poll until it is reconciled.
 */
import { report_error } from "@/errors/report";
import type { IMsg } from "@/queue/types";
import { push_events } from "../partner/events";
import {
  emit_payout_returned,
  emit_payout_settled,
} from "../partner/payment-events";
import { db } from "../pg/db";
import type { DbOrTx } from "../pg/queries/helpers";
import { npo_payout_method } from "../pg/queries/manual-wire";
import { npo_balance_update, npo_get_locked } from "../pg/queries/npo";
import { run_netted_usd, unrecover_owed } from "../pg/queries/owed";
import {
  legacy_losses_locked,
  npos_with_returned_payouts,
  payouts_own_loss,
  returned_missing_recipient,
  run_payouts_locked,
  type SettlementRow,
  settlement_figures_fill,
  settlement_locked,
  settlement_npo_id,
  settlement_payouts_move,
  settlement_recipient_fill,
  settlement_status_set,
  settlements_to_poll,
} from "../pg/queries/payout";
import { reverse_unfunded_payout_loss } from "../refund/unfunded";
import { lock_run } from "./owed-run";
import { MANUAL_WIRE_REPENDED, resend_returned } from "./resend-returned";
import { type ITransferFigures, wise_figures } from "./sent-figures";
import { payout_cents, payout_total } from "./transfer";
import { poll_commission_returns } from "./wise-return-commission";
import {
  AWAITING_REPAIR,
  alert,
  CHARGED_BACK,
  DELIVERED,
  FINAL,
  MONEY_BACK,
  ORDINARY,
  PAID,
  RETURNED,
  RETURNING,
  read_transfer,
  type TransferState,
  WINDOW_DAYS,
} from "./wise-states";

export { AWAITING_REPAIR, alert, RETURNED, type TransferState };

export type ReturnResult =
  | { status: "not_found" }
  /** paid by another route: there is no wise transfer to take back */
  | { status: "paid_elsewhere" }
  /** an earlier detection already took it back */
  | { status: "already_returned" }
  /** marked returned with nothing credited: no payout of it was left to take back */
  | { status: "nothing_to_return" }
  | { status: "gross_mismatch"; recomputed: number; ledger: number }
  /** loss-refunded payouts of the run carry no owner and another settlement
   * lists them too: nothing written but the state; `first` is false on every
   * poll after the one that told ops */
  | { status: "ownership_unclear"; first: boolean }
  /** nothing written; reported and told to ops */
  | { status: "failed" }
  | {
      status: "returned";
      credited: number;
      returned: string[];
      loss_reversed: string[];
      moved_on: string[];
      kept: IKept[];
    };

/** what an ops alert says of the hold a returned or bounced transfer puts on
 * its npo (`npo_return_hold`) */
const HELD =
  "the npo's grants are held until a different bank account is made its default (they are not held if that already happened after the transfer was sent, or if the npo is paid by manual wire)";

interface IKept {
  id: string;
  reason: string;
  pre_ledger: boolean;
}

/**
 * takes back the run behind settlement `id`, whose wise transfer came back:
 * once, in one transaction. locks as `release()` in ./settle does, with the
 * settlement added (only this locks it): the npo's run lock, the settlement,
 * the payouts, the npo, the owed rows
 */
export async function return_settlement(
  id: string,
  recipient?: string
): Promise<ReturnResult> {
  let out: {
    res: ReturnResult;
    s?: SettlementRow;
    npo_name?: string;
    msgs?: IMsg[];
  };
  try {
    out = await db.transaction(async (tx) => {
      const npo_id = await settlement_npo_id(tx, id);
      if (npo_id === undefined) return { res: { status: "not_found" } };
      if (npo_id !== null) await lock_run(tx, `grant_run:npo:${npo_id}`);
      const s = await settlement_locked(tx, id);
      if (!s) return { res: { status: "not_found" } };
      // not a wise transfer: nothing to take back, no recipient to store
      if (s.status === PAID) return { res: { status: "paid_elsewhere" } };
      if (recipient) await settlement_recipient_fill(tx, id, recipient);
      if (s.status === RETURNED) return { res: { status: "already_returned" } };
      return take_back(tx, s);
    });
  } catch (err) {
    report_error(err, { settlement_id: id });
    await alert({
      title: `Wise transfer returned, not recorded: settlement ${id}`,
      body: `taking the run back failed and nothing was written. if the transfer's money is back in the Wise balance, the next poll tries again; if the transfer was charged back, no poll does, so run return_settlement("${id}") again.\nif it keeps failing, take it back by hand, in one transaction: set the settlement to returned (without that nothing holds the npo, and its payouts go out again to the account that bounced), set the settled, processing and bounced payouts whose settled_id is ${id} to returned, credit the npo's cash by the total of those payouts, and undo the run's owed deductions (unrecover_owed, with the settlement's other_id as ref).\nfor each payout with that settled_id already refunded to its donor (refunded_loss), also credit the cash by its amount, then, in a savepoint, run reverse_unfunded_payout_loss with its id, which redoes the refund as if the payout had never been sent. if that answers kept or fails, take its amount back off the cash and leave the payout as it is; unless it answered pre_ledger, also credit that amount on the gift's owed row, which still counts it`,
      fields: [{ name: "settlement", value: id }],
    });
    return { status: "failed" };
  }
  await push_events(out.msgs ?? []);
  await announce(out.res, out.s, out.npo_name);
  if (out.res.status === "returned" && out.s?.npo_id != null) {
    await resend_after_return(out.s.npo_id);
  }
  return out.res;
}

/** an account approved or made default after the transfer was sent found
 * nothing returned to re-send then, so the payouts just returned go out
 * again now unless the npo is held. reported, never thrown past the return
 * that already committed */
async function resend_after_return(npo_id: number) {
  try {
    const res = await resend_returned(npo_id);
    if (res.status !== "resent") return;
    await alert({
      type: "NOTICE",
      title: `Returned payouts pending again for npo:${npo_id}`,
      body: res.manual_wire
        ? `the npo is paid by manual wire: ${MANUAL_WIRE_REPENDED} (found on the poll that retries a re-send that did not land, or right after the return)`
        : "the npo's account that grants pay was approved or made default after the returned transfer was sent: these payouts are pending again and go out with the next grants run (found on the poll that retries a re-send that did not land, or right after the return)",
      fields: [{ name: "payout_ids", value: res.ids.join(", ") }],
    });
  } catch (err) {
    report_error(err, { npo_id });
  }
}

async function take_back(
  tx: DbOrTx,
  s: SettlementRow
): Promise<{
  res: ReturnResult;
  s: SettlementRow;
  npo_name?: string;
  msgs?: IMsg[];
}> {
  // `settled_id` names one settlement: a second one sharing these sources
  // (a run sent again by hand) owns no payout, and taking any back would
  // credit the npo twice. the settle stamps it on every payout of the run,
  // those a refund took in flight included
  const owned = await run_payouts_locked(tx, s);
  // a run recorded before the settle stamped loss-refunded payouts in flight
  // has some with no owner. they are this run's when no other settlement lists
  // them, and not decidable when one does: never credit those
  const legacy = await legacy_losses_locked(tx, s);
  if (legacy.shared) {
    const first = s.status !== AWAITING_REPAIR;
    if (first) await settlement_status_set(tx, s.id, s.status, AWAITING_REPAIR);
    return { res: { status: "ownership_unclear", first }, s };
  }
  const run = [...owned, ...legacy.rows];
  const npo_id = s.npo_id;
  if (npo_id === null || run.length === 0) {
    await settlement_status_set(tx, s.id, s.status, RETURNED);
    return { res: { status: "nothing_to_return" }, s };
  }
  const recomputed = payout_total(run.map((p) => p.amount));
  const ledger =
    s.other_id === null
      ? s.amount
      : s.amount + (await run_netted_usd(tx, { npo_id }, s.other_id));
  if (payout_cents([recomputed]) !== payout_cents([ledger])) {
    return { res: { status: "gross_mismatch", recomputed, ledger }, s };
  }

  // reconciled: the unowned ones are this run's, once and for all
  await payouts_own_loss(
    tx,
    legacy.rows.map((p) => p.id),
    s.id
  );
  // sent, still on its way or bounced: the money is back whichever the payout
  // had reached, and the npo was never paid it
  const returned = await settlement_payouts_move(
    tx,
    s.id,
    ["settled", "processing", "bounced"],
    { type: "returned" }
  );
  const losses = run.filter((p) => p.type === "refunded_loss").map((p) => p.id);
  const taken = new Set([...returned, ...losses]);
  const moved_on = run.map((p) => p.id).filter((id) => !taken.has(id));
  await settlement_status_set(tx, s.id, s.status, RETURNED);
  if (taken.size === 0) return { res: { status: "nothing_to_return" }, s };

  const npo = await npo_get_locked(tx, npo_id);
  const credited = payout_total(
    run.filter((p) => taken.has(p.id)).map((p) => p.amount)
  );
  // before the loss reversals: each expects the npo to hold its cash share
  await npo_balance_update(
    tx,
    npo_id,
    { liq: 0, lock: 0, lock_units: 0, cash: credited },
    "inc"
  );
  if (s.other_id !== null) {
    await unrecover_owed(tx, {
      npo_id,
      ref: s.other_id,
      now: new Date().toISOString(),
    });
  }
  const kept: IKept[] = [];
  const loss_reversed: string[] = [];
  for (const id of losses) {
    try {
      const r = await tx.transaction((sp) =>
        reverse_unfunded_payout_loss(sp, id)
      );
      if (r.status === "kept") {
        kept.push({ id, reason: r.reason, pre_ledger: r.pre_ledger === true });
      } else loss_reversed.push(id);
    } catch (err) {
      report_error(err, { payout_id: id, settlement_id: s.id });
      kept.push({ id, reason: String(err), pre_ledger: false });
    }
  }
  // last, so the tenant's event lock is held only to commit. a partial return
  // takes the share of the grant its payouts were of the run's gross
  const run_gross = payout_total(run.map((p) => p.amount));
  const msgs = await emit_payout_returned(tx, {
    npo_id,
    payout_id: s.id,
    return_id: `ret_${s.id}`,
    amount_usd: run_gross > 0 ? (s.amount * credited) / run_gross : s.amount,
    returned_at: new Date().toISOString(),
  });
  return {
    res: {
      status: "returned",
      credited,
      returned,
      loss_reversed,
      moved_on,
      kept,
    },
    s,
    npo_name: npo?.name,
    msgs,
  };
}

async function announce(
  res: ReturnResult,
  s: SettlementRow | undefined,
  npo_name: string | undefined
) {
  if (!s) return;
  const npo = `${s.npo_id}${npo_name ? `: ${npo_name}` : ""}`;
  const base = [
    { name: "npo", value: npo },
    { name: "settlement", value: s.id },
  ];
  if (res.status === "gross_mismatch") {
    await alert({
      title: `Wise transfer returned, run does not add up: npo:${s.npo_id}`,
      body: `settlement ${s.id}'s transfer came back or was charged back, but its payouts total ${res.recomputed} while the ledger says the run's gross was ${res.ledger} (settlement amount plus what the run netted under ref ${s.other_id}). nothing was changed. reconcile it by hand. if the money came back, each poll tries again; if the transfer was charged back, no poll does, so run return_settlement("${s.id}") again afterwards`,
      fields: [
        ...base,
        { name: "recomputed", value: res.recomputed.toString() },
        { name: "ledger", value: res.ledger.toString() },
      ],
    });
    return;
  }
  if (res.status === "ownership_unclear") {
    if (!res.first) return;
    await alert({
      title: `Wise transfer returned, payouts' owner unclear: npo:${s.npo_id}`,
      body: `settlement ${s.id}'s transfer came back or was charged back, but loss-refunded payouts listed in its sources carry no settlement and another settlement lists them too, so which run owns them can't be told. nothing was credited; the settlement is marked ${AWAITING_REPAIR} and each poll tries again, unless the transfer was charged back. if this is the transfer that paid them, stamp settled_id on those payouts by hand and, if it was charged back, then run return_settlement("${s.id}") again; a hand-sent copy of another run owns none, so leave it. either way, as after any returned transfer, ${HELD}. if a different account lifts the hold first, this repair is still pending`,
      fields: base,
    });
    return;
  }
  if (res.status === "nothing_to_return") {
    await alert({
      title: `Wise transfer returned, nothing to return: npo:${s.npo_id}`,
      body: `settlement ${s.id}'s transfer came back, but no payout of it was left to take back (already returned, moved on, or this settlement owns none), so the npo was credited nothing. check by hand`,
      fields: [...base, { name: "amount", value: s.amount.toString() }],
    });
    return;
  }
  if (res.status !== "returned") return;
  const ids = (xs: string[]) => xs.join(", ");
  const manual_wire =
    s.npo_id !== null &&
    (await npo_payout_method(db, s.npo_id)) === "manual_wire";
  await alert({
    title: `Wise transfer returned for npo:${s.npo_id}`,
    body: manual_wire
      ? `the npo's cash is credited back, and the npo is paid by manual wire: ${MANUAL_WIRE_REPENDED}`
      : "the npo's cash is credited back and its payouts wait as returned until a different bank account is made its default, then go out with the next grants run (they are pending again at once if that already happened after the transfer was sent)",
    fields: [
      ...base,
      { name: "amount", value: res.credited.toString() },
      { name: "payout_ids", value: ids(res.returned) },
      ...(res.loss_reversed.length > 0
        ? [{ name: "loss_refund_reversed", value: ids(res.loss_reversed) }]
        : []),
      ...(res.moved_on.length > 0
        ? [{ name: "moved_on_not_credited", value: ids(res.moved_on) }]
        : []),
    ],
  });
  for (const pre_ledger of [true, false]) {
    const kept = res.kept.filter((k) => k.pre_ledger === pre_ledger);
    if (kept.length === 0) continue;
    await alert({
      title: `Wise transfer returned with a loss refund not reversed, npo:${s.npo_id}`,
      body: pre_ledger
        ? `these payouts were loss-refunded, and their transfer came back. the loss could not be reversed automatically, so the npo's cash now carries them and their loss log records a loss that did not happen: debit the cash or reverse the loss log. settlement ${s.id}`
        : `these payouts were refunded as owed, and their transfer came back. the refund could not be redone as if they were pending, so the npo's cash now carries each one's cash share and the gift's owed row still counts it: debit the npo's cash by each one's cash share, then credit that amount on the gift's owed row. settlement ${s.id}`,
      fields: [
        ...base,
        {
          name: "not_reversed",
          value: kept.map((k) => `${k.id}: ${k.reason}`).join("\n"),
        },
      ],
    });
  }
}

/**
 * asks wise the state of every grants-run transfer not yet final (an open one
 * whatever its age; a delivered one for 90 days), and stores it on its
 * settlement when it changed: the stored state is what makes each change act
 * and alert once. a transfer reported sent settles its payouts; money back
 * takes the run back (`return_settlement`); any other state off the ordinary
 * path bounces its payouts, holds the npo and is told to ops
 */
export async function poll_wise_returns(state_of: TransferState) {
  const since = new Date(
    Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();
  for (const s of await settlements_to_poll(since, FINAL)) {
    try {
      const {
        status: state,
        recipient,
        figures,
      } = await read_transfer(state_of, s.id);
      if (recipient) await settlement_recipient_fill(db, s.id, recipient);
      if (state === s.status) continue;
      if (state === MONEY_BACK) {
        await return_settlement(s.id, recipient);
        continue;
      }
      const changed = await record_state(s, state, figures);
      if (changed && !ORDINARY.has(state)) {
        await alert({
          title: `Wise transfer ${state}: npo:${s.npo_id}`,
          body:
            state === CHARGED_BACK
              ? `this transfer was charged back: nothing was credited or re-sent, and it is not polled again. its payouts stay Bounced, and ${HELD}. resolve it by hand, on the server: no staff page does it.\nif the money did not reach the npo, it is still owed: never cancel the payouts, as a cancelled one is never paid. run return_settlement("${s.id}") instead: it credits the npo's cash, undoes the run's owed deductions and, once the npo's grants are not held, puts the payouts back to pending for the next grants run or wire to pay.\nif the money did reach the npo, set the bounced payouts whose settled_id is ${s.id} to settled, with a settled_date: at once if the npo is paid by manual wire, otherwise only when a different account is its default. settling them earlier can end the hold, and the next grants run would then pay the npo's other pending payouts to the account that was charged back`
              : RETURNING.has(state)
                ? `Wise is returning this transfer, or may still deliver it: its payouts show as Bounced, and ${HELD}. if the transfer reaches ${MONEY_BACK}, the next poll takes the run back by itself; if Wise delivers it late, the payouts become Settled and the hold lifts. Change nothing by hand`
                : `its payouts show as Bounced, and ${HELD}. check the transfer in Wise. if Wise delivers it, the payouts become Settled and the hold lifts. if Wise refunds it, the next poll takes the run back, and they are pending again once the npo's grants are not held`,
          fields: [
            { name: "settlement", value: s.id },
            { name: "state", value: state },
            { name: "was", value: s.status || "(none stored)" },
            { name: "amount", value: s.amount.toString() },
          ],
        });
      }
    } catch (err) {
      report_error(err, { settlement_id: s.id });
    }
  }
  await fill_recipients(state_of);
  await poll_commission_returns(state_of);
  // after the returns above, so a slow or large re-send backlog never delays finding them
  await retry_resends();
}

/**
 * stores the wise state a transfer is now in and moves the payouts it owns
 * with it, in one transaction so the stored state never says what the payouts
 * don't: `outgoing_payment_sent` settles those still `processing`, or
 * `bounced` and delivered late; a state off the ordinary path bounces those
 * `processing` or `settled`; back on the path short of delivery, a `bounced`
 * one is `processing` again. `figures` are stored on delivery alone: before it
 * wise can still change them. false when another writer stored it first
 */
async function record_state(
  s: SettlementRow,
  state: string,
  figures?: ITransferFigures
) {
  let msgs: IMsg[] = [];
  const changed = await db.transaction(async (tx) => {
    if (s.npo_id !== null) await lock_run(tx, `grant_run:npo:${s.npo_id}`);
    const changed = await settlement_status_set(tx, s.id, s.status, state);
    if (!changed) return false;
    if (state === DELIVERED) {
      await settlement_figures_fill(tx, s.id, wise_figures(s.amount, figures));
      const settled_at = new Date().toISOString();
      const moved = await settlement_payouts_move(
        tx,
        s.id,
        ["processing", "bounced"],
        { type: "settled", settled_date: settled_at, settled_id: s.id }
      );
      // the site books income on this event only, so it goes with the move
      // that settles the grant, once (a late delivery after a bounce repeats
      // its key and writes nothing)
      if (moved.length > 0 && s.npo_id !== null) {
        msgs = await emit_payout_settled(tx, {
          npo_id: s.npo_id,
          payout_id: s.id,
          amount_usd: s.amount,
          settled_at,
          sources: s.sources ?? [],
        });
      }
    } else if (ORDINARY.has(state)) {
      // wise has it moving again: a bounce that is no longer one
      await settlement_payouts_move(tx, s.id, ["bounced"], {
        type: "processing",
        ref: s.other_id ?? "",
      });
    } else {
      await settlement_payouts_move(tx, s.id, ["processing", "settled"], {
        type: "bounced",
      });
    }
    return true;
  });
  await push_events(msgs);
  return changed;
}

/** a returned run recorded before its recipient was stored: the transfer
 * still names it, and the npo's hold can't lift without it */
async function fill_recipients(state_of: TransferState) {
  try {
    for (const s of await returned_missing_recipient()) {
      try {
        const { recipient } = await read_transfer(state_of, s.id);
        if (recipient) await settlement_recipient_fill(db, s.id, recipient);
      } catch (err) {
        report_error(err, { settlement_id: s.id });
      }
    }
  } catch (err) {
    report_error(err);
  }
}

/** every npo still holding `returned` payouts is asked to re-send them again:
 * the one call right after a return can fail, and the settlement is final by
 * then, so nothing else would try. `resend_returned` moves nothing while the
 * npo is held, so a repeat is safe. a failure is reported, and the payouts stay
 * `returned` for the next poll */
async function retry_resends() {
  try {
    for (const npo_id of await npos_with_returned_payouts()) {
      await resend_after_return(npo_id);
    }
  } catch (err) {
    report_error(err);
  }
}

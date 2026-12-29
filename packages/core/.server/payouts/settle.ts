import { report_error } from "@/errors/report";
import type { PayoutMethod } from "@/payouts";
import { PAID } from "@/payouts/wise-path";
import type { Alert } from "@/slack";
import { stage } from "../env";
import { aws_monitor } from "../kit/slack";
import { push_events } from "../partner/events";
import { emit_payout_settled } from "../partner/payment-events";
import { db } from "../pg/db";
import { npo_default_bapp } from "../pg/queries/banking";
import type { DbOrTx } from "../pg/queries/helpers";
import { npo_balance_update, npo_get_locked } from "../pg/queries/npo";
import { outstanding_for_npo, unrecover_owed } from "../pg/queries/owed";
import {
  type ISentFigures,
  npo_last_return,
  payouts_funded,
  payouts_in,
  payouts_move,
  payouts_own_loss,
  pending_payouts_locked,
  settlement_put,
} from "../pg/queries/payout";
import { reverse_unfunded_payout_loss } from "../refund/unfunded";
import {
  deduct,
  emit_repaid,
  lock_run,
  owed_netting_on,
  undo_deductions,
} from "./owed-run";
import { payout_plan } from "./payout-plan";
import { type IReturnHold, npo_return_hold } from "./resend-returned";
import {
  NotFundedError,
  not_funded_reason,
  recovered_run_ref,
  transfer_ref,
} from "./transfer";

/**
 * wires the money: returns the transfer id once funding was accepted. throws
 * `NotFundedError` only when wise was never asked to fund or refused funding
 * outright; any other throw means the money may have moved.
 */
export type Pay = (ref: string, total: number) => Promise<number | string>;

export type SettleResult =
  | { status: "none_pending" }
  | { status: "under_minimum"; total: number; minimum: number }
  /** a returned transfer holds the npo's payouts: read under the run lock, so
   * a return committing after the cron's eligibility read stops the claim */
  | { status: "held"; hold: IReturnHold }
  /** a return is on record and the account that cleared the hold is not the
   * recipient the caller resolved earlier: nothing claimed, the next run pays
   * the current one */
  | { status: "recipient_changed"; ref_key: string }
  | {
      status: "released";
      ref: string;
      total: number;
      payout_ids: string[];
      reason: string;
    }
  | { status: "unreleased"; ref: string }
  | { status: "fund_unknown"; ref: string }
  | { status: "unrecorded"; ref: string; transfer_id: string }
  /** funded and recorded: the payouts are `processing` until wise reports the transfer sent */
  | { status: "settled"; ref: string; total: number; transfer_id: string }
  /** every payout went to what the npo owes: settled with no transfer */
  | { status: "recovered"; ref: string; total: number }
  | { status: "no_recipient"; total: number }
  /** a recorded send whose amount is not what the claim nets: nothing written */
  | { status: "amount_mismatch"; net: number }
  /** a recorded send for payouts that are no longer exactly the npo's pending
   * set: nothing written */
  | { status: "payouts_changed" }
  /** a recorded send: its payouts settled and the balance debited with it */
  | { status: "wired"; settlement_id: string; total: number };

export interface ISettleNpo {
  id: number;
  name: string;
  /** resolved by the caller: the npo's own minimum or the platform default */
  payout_minimum: number;
  /** a `manual_wire` npo is paid by hand, never to a wise recipient, so a
   * returned wise transfer neither holds it nor changes its recipient */
  payout_method?: PayoutMethod;
}

export interface IRecipient {
  /** names the recipient; the ref binds it with the claimed set and total */
  ref_key: string;
  pay: Pay;
}

/**
 * a send made outside the app (a wire sent by hand), recorded with the
 * claim in its one transaction: the payouts end settled, never `processing`,
 * and the settlement is stored `PAID` so no poll ever reads it as a transfer
 */
export interface IRecordedSend {
  /** keyed on the send's own reference, so recording one send twice collides */
  settlement_id: string;
  /** the send's own reference, stored as the settlement's `other_id` */
  reference: string;
  /** iso; the settlement's date and its payouts' `settled_date` */
  date: string;
  /** whether the send is what the claim nets; false refuses with nothing written */
  matches: (net: number) => boolean;
  /** what the provider sent and its fee; unknown when absent */
  figures?: ISentFigures;
  /** records the send against its settlement, in the claim's tx; moves no money */
  record: (tx: DbOrTx, settlement_id: string) => Promise<void>;
}

const is_recorded = (to: IRecipient | IRecordedSend): to is IRecordedSend =>
  "settlement_id" in to;

const distinct_ids = (ids: string[]) =>
  ids.length > 0 && new Set(ids).size === ids.length;

/** every one of `ids` came back locked as `npo_id`'s pending payout */
const all_of_npo = (
  locked: { npo_id: number }[],
  ids: string[],
  npo_id: number
) => locked.length === ids.length && locked.every((p) => p.npo_id === npo_id);

/** `to` is null for an npo with no recipient: only a run that sends nothing
 * settles */
export async function settle_npo_payouts(
  npo: ISettleNpo,
  payout_ids: string[],
  to: IRecipient | IRecordedSend | null
): Promise<SettleResult> {
  const nets = await owed_netting_on();
  const claim = await db.transaction(async (tx) => {
    // the lock `return_settlement` and `resend_returned` take: the hold read
    // and the claim below happen with no return or re-send in between
    await lock_npo_run(tx, npo.id);
    const by_wise = npo.payout_method !== "manual_wire";
    const hold = by_wise ? await npo_return_hold(npo.id, tx) : null;
    if (hold) return { status: "held", hold } as const;
    // eligibility resolved `to` before this lock: a return and a newer default
    // account since then cleared the hold, but `to` is still the account that
    // bounced
    if (
      by_wise &&
      to !== null &&
      !is_recorded(to) &&
      (await npo_last_return(npo.id, tx))
    ) {
      const now = await npo_default_bapp(npo.id, tx);
      if (now === undefined || String(now.id) !== to.ref_key) {
        return { status: "recipient_changed", ref_key: to.ref_key } as const;
      }
    }
    // a recorded send covers exactly the payouts it was sent for: every one
    // still this npo's and pending, or none of it is recorded. one pending
    // since stays for the next send
    const recorded = to !== null && is_recorded(to);
    if (recorded && !distinct_ids(payout_ids)) {
      return { status: "payouts_changed" } as const;
    }
    const locked = await pending_payouts_locked(tx, payout_ids);
    if (recorded && !all_of_npo(locked, payout_ids, npo.id)) {
      return { status: "payouts_changed" } as const;
    }
    if (locked.length === 0) return { status: "none_pending" } as const;
    // a refund locks payout, then npo, then owed row; the claim does too
    if (nets) await npo_get_locked(tx, npo.id);
    // wise moves cents: the minimum, quote and cash debit all start from this one figure
    const owed = nets ? await outstanding_for_npo(tx, npo.id) : [];
    const plan = payout_plan(
      locked.map((p) => p.amount),
      owed,
      npo.payout_minimum
    );
    const { gross } = plan;
    if (plan.status === "under_minimum") {
      const { net: total, minimum } = plan;
      return { status: "under_minimum", total, minimum } as const;
    }
    const ids = locked.map((p) => p.id);
    if (to !== null && is_recorded(to)) {
      if (plan.status === "recover_only") {
        return { status: "amount_mismatch", net: 0 } as const;
      }
      if (!to.matches(plan.net)) {
        return { status: "amount_mismatch", net: plan.net } as const;
      }
      const repaid = await deduct(
        tx,
        { npo_id: npo.id },
        "grant_run",
        plan,
        to.settlement_id
      );
      // the cash debit is the gross, as on the wise path; the recovered share is part of it
      const balance_debit = gross;
      const settled_msgs = await settle_recorded(
        tx,
        npo.id,
        locked,
        plan.net,
        balance_debit,
        to
      );
      const msgs = [
        ...settled_msgs,
        ...(await emit_repaid(tx, npo.id, repaid)),
      ];
      return {
        status: "wired",
        settlement_id: to.settlement_id,
        total: plan.net,
        msgs,
      } as const;
    }
    if (plan.status === "recover_only") {
      const ref = recovered_run_ref(npo.id, ids);
      const repaid = await deduct(
        tx,
        { npo_id: npo.id },
        "grant_run",
        plan,
        ref
      );
      await settle_recovered(tx, npo.id, locked, gross, ref);
      const msgs = await emit_repaid(tx, npo.id, repaid);
      return { status: "recovered", ref, total: gross, msgs } as const;
    }
    const total = plan.net;
    if (to === null) return { status: "no_recipient", total } as const;
    // stored with the claim: a run that dies past here leaves only the rows to reconcile by
    const ref = transfer_ref(to.ref_key, total, ids);
    const repaid = await deduct(tx, { npo_id: npo.id }, "grant_run", plan, ref);
    await payouts_move(tx, ids, "pending", { type: "processing", ref });
    return {
      status: "claimed",
      payouts: locked,
      ids,
      gross,
      total,
      ref,
      to,
      repaid,
    } as const;
  });
  if (claim.status === "wired") {
    const { msgs, ...wired } = claim;
    await push_events(msgs);
    return wired;
  }
  if (claim.status === "recovered") {
    const { msgs, ...recovered } = claim;
    await push_events(msgs);
    return recovered;
  }
  if (claim.status !== "claimed") return claim;
  const {
    payouts: claimed,
    ids,
    gross,
    total,
    ref,
    to: recipient,
    repaid,
  } = claim;

  const fields = [
    { name: "npo", value: `${npo.id}: ${npo.name}` },
    { name: "recipient", value: recipient.ref_key },
    { name: "amount", value: total.toString() },
    { name: "payout_ids", value: ids.join(", ") },
  ];

  let transfer_id: string;
  try {
    const paid = await recipient.pay(ref, total);
    transfer_id = String(paid);
  } catch (err) {
    const ctx = { npo_id: npo.id, ref, payout_ids: ids };
    if (err instanceof NotFundedError) {
      const reason = not_funded_reason(err.cause, err.step);
      const err_ctx = { ...ctx, ...(err.step && { step: err.step }) };
      let released: IRelease;
      try {
        released = await db.transaction((tx) =>
          release(tx, ids, nets ? { npo_id: npo.id, ref } : undefined)
        );
      } catch (release_err) {
        report_error(err.cause, err_ctx);
        report_error(release_err, err_ctx);
        const reset = nets
          ? `these payouts are safe to reset to pending only with this run's deductions taken back: ${undo_deductions({ npo_id: npo.id }, ref)}`
          : "these payouts are safe to reset to pending";
        await alert({
          title: `not funded, release failed for npo:${npo.id}`,
          body: `the transfer was not funded (${reason}); ${reset}. customerTransactionId ${ref}`,
          fields,
        });
        return { status: "unreleased", ref };
      }
      const { not_released, kept } = released;
      report_error(err.cause, {
        ...err_ctx,
        ...(not_released.length > 0 && { not_released }),
      });
      // ops undoes a refund from before the owed ledger another way
      for (const pre_ledger of [true, false]) {
        const payouts = kept.filter((k) => k.pre_ledger === pre_ledger);
        if (payouts.length === 0) continue;
        await alert({
          title: `refunded ${pre_ledger ? "as a loss" : "as owed"} but never paid, npo:${npo.id}`,
          body: pre_ledger
            ? `these payouts were loss-refunded while their transfer was in flight, and the transfer failed before funding. the loss could not be reversed automatically, so the npo's cash still carries them and their loss log records a loss that did not happen: debit the cash or reverse the loss log. customerTransactionId ${ref}`
            : `these payouts were refunded while their transfer was in flight, and the transfer failed before funding, so the npo was never paid them. the refund could not be redone as if they were pending, so the npo's cash still carries each one's cash share and the gift's owed row stays, still counting it: debit the npo's cash by each one's cash share, then credit that amount on the gift's owed row. customerTransactionId ${ref}`,
          fields: [
            ...fields,
            {
              name: "not_reversed",
              value: payouts.map((k) => `${k.id}: ${k.reason}`).join("\n"),
            },
          ],
        });
      }
      return { status: "released", ref, total, payout_ids: ids, reason };
    }
    report_error(err, ctx);
    await alert({
      title: `funding status unknown for npo:${npo.id}`,
      body: `do not reset these payouts to pending or pay them again; reconcile in Wise by customerTransactionId ${ref}`,
      fields,
    });
    return { status: "fund_unknown", ref };
  }

  const date = new Date().toISOString();
  let unsettled: string[];
  let msgs: Awaited<ReturnType<typeof emit_repaid>>;
  try {
    ({ unsettled, msgs } = await db.transaction(async (tx) => {
      // before the payouts: their settled_id references it
      await settlement_put(tx, {
        id: transfer_id,
        other_id: ref,
        npo_id: npo.id,
        date,
        amount: total,
        sources: claimed.map((p) => p.source_id),
        status: "",
        recipient_id: recipient.ref_key,
      });
      // not settled yet: they stay `processing` until wise reports the
      // transfer sent (`poll_wise_returns`), owned by it from here
      const settled = await payouts_funded(tx, ids, transfer_id);
      await npo_balance_update(
        tx,
        npo.id,
        { liq: 0, lock: 0, lock_units: 0, cash: gross },
        "dec"
      );
      // a loss refund may take a payout in flight; the npo keeps that money
      const moved_on = ids.filter((id) => !settled.includes(id));
      const loss_refunded = await payouts_in(tx, moved_on, "refunded_loss");
      // stamp these with the run too: a return finds its payouts by
      // `settled_id`, and a copy of the run sharing its sources must never
      // take them
      await payouts_own_loss(tx, loss_refunded, transfer_id);
      // emitted once funding is recorded, never at the claim, so an unfunded
      // transfer that releases its deductions never tells a site it was repaid
      const msgs = await emit_repaid(tx, npo.id, repaid);
      return {
        unsettled: moved_on.filter((id) => !loss_refunded.includes(id)),
        msgs,
      };
    }));
  } catch (err) {
    report_error(err, {
      npo_id: npo.id,
      ref,
      transfer_id,
      payout_ids: ids,
    });
    // the commit may have landed with its reply lost, so the alert says check first
    await alert({
      title: `funded, not recorded for npo:${npo.id}`,
      body: `do not reset these payouts to pending or pay them again; Wise transfer ${transfer_id} (customerTransactionId ${ref}) was funded. if the payouts are still processing and name no settled_id, record the settlement by hand: its settlement amount is the net, ${total}; debit the npo's cash by the gross, ${gross}; also set settled_id to ${transfer_id} on any of these payouts a refund moved to refunded_loss while the transfer was in flight, or a return of the transfer will not find them`,
      fields: [...fields, { name: "gross", value: gross.toString() }],
    });
    return { status: "unrecorded", ref, transfer_id };
  }
  await push_events(msgs);
  if (unsettled.length > 0) {
    await alert({
      title: `paid but not stamped with its transfer, npo:${npo.id}`,
      body: `Wise transfer ${transfer_id} (customerTransactionId ${ref}) paid these payouts and is recorded, but they had already moved out of processing by a path other than a loss refund, so they were not stamped with the transfer. check each before the next run: one back in pending is paid again`,
      fields: [...fields, { name: "unsettled", value: unsettled.join(", ") }],
    });
  }
  return { status: "settled", ref, total, transfer_id };
}

/** settles a recorded send's net: its payouts end settled and the npo's cash
 * is debited, in the claim's tx */
async function settle_recorded(
  tx: DbOrTx,
  npo_id: number,
  payouts: { id: string; source_id: string }[],
  net: number,
  balance_debit: number,
  send: IRecordedSend
) {
  await settlement_put(tx, {
    id: send.settlement_id,
    other_id: send.reference,
    npo_id,
    date: send.date,
    amount: net,
    sources: payouts.map((p) => p.source_id),
    status: PAID,
    ...send.figures,
  });
  await payouts_move(
    tx,
    payouts.map((p) => p.id),
    "pending",
    {
      type: "settled",
      settled_date: send.date,
      settled_id: send.settlement_id,
    }
  );
  await npo_balance_update(
    tx,
    npo_id,
    { liq: 0, lock: 0, lock_units: 0, cash: balance_debit },
    "dec"
  );
  await send.record(tx, send.settlement_id);
  // the wire is the grant going out: the site books income on this event
  return emit_payout_settled(tx, {
    npo_id,
    payout_id: send.settlement_id,
    amount_usd: net,
    settled_at: send.date,
    sources: payouts.map((p) => p.source_id),
  });
}

/** a settlement of $0 under the run's ref, no transfer behind it */
async function settle_recovered(
  tx: DbOrTx,
  npo_id: number,
  payouts: { id: string; source_id: string }[],
  gross: number,
  ref: string
) {
  const date = new Date().toISOString();
  await settlement_put(tx, {
    id: ref,
    other_id: null,
    npo_id,
    date,
    amount: 0,
    sources: payouts.map((p) => p.source_id),
    status: "",
  });
  const ids = payouts.map((p) => p.id);
  await payouts_move(tx, ids, "pending", {
    type: "settled",
    settled_date: date,
    settled_id: ref,
  });
  await npo_balance_update(
    tx,
    npo_id,
    { liq: 0, lock: 0, lock_units: 0, cash: gross },
    "dec"
  );
}

interface IRelease {
  not_released: string[];
  /** refunded in flight and not reversed, so what the npo owes (or, for a
   * refund recorded before the owed ledger, its loss log) still counts a payout
   * the npo was never paid */
  kept: { id: string; reason: string; pre_ledger: boolean }[];
}

/**
 * back to pending, for a transfer that was never funded. one loss-refunded
 * while in flight is refunded as if it had been pending; each in its own
 * savepoint, so one that fails leaves the others and the release standing.
 * `run` names a claim that netted what the npo owes: its deductions are
 * undone with it, or the release fails whole and the payouts stay claimed
 */
async function release(
  tx: DbOrTx,
  ids: string[],
  run?: { npo_id: number; ref: string }
): Promise<IRelease> {
  if (run) await lock_npo_run(tx, run.npo_id);
  const released = await payouts_move(tx, ids, "processing", {
    type: "pending",
  });
  if (run) {
    // payout, then npo, then owed row: the order a refund locks them in
    await npo_get_locked(tx, run.npo_id);
    await unrecover_owed(tx, { ...run, now: new Date().toISOString() });
  }
  const not_released = ids.filter((id) => !released.includes(id));
  const kept: IRelease["kept"] = [];
  for (const id of await payouts_in(tx, not_released, "refunded_loss")) {
    try {
      const r = await tx.transaction((sp) =>
        reverse_unfunded_payout_loss(sp, id)
      );
      if (r.status === "kept") {
        kept.push({ id, reason: r.reason, pre_ledger: r.pre_ledger === true });
      }
    } catch (err) {
      report_error(err, { payout_id: id });
      kept.push({ id, reason: String(err), pre_ledger: false });
    }
  }
  return { not_released, kept };
}

const lock_npo_run = (tx: DbOrTx, npo_id: number) =>
  lock_run(tx, `grant_run:npo:${npo_id}`);

/** an alert that fails to send is reported, never thrown past the money */
async function alert(a: Omit<Alert, "from" | "type">) {
  try {
    await aws_monitor.send_alert({
      ...a,
      type: "ERROR",
      from: `grants-processor:${stage}`,
    });
  } catch (err) {
    report_error(err, { alert: a.title });
  }
}

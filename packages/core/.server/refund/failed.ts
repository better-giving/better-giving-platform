import { and, eq } from "drizzle-orm";
import { type IDonation, is_reversed } from "@/donations";
import { humanize } from "@/helpers/decimal";
import type { IMsg } from "@/queue/types";
import { push_events } from "../partner/events";
import { emit_reversal_event } from "../partner/payment-events";
import { db } from "../pg/db";
import { donation_lock } from "../pg/queries/donation";
import type { DbOrTx } from "../pg/queries/helpers";
import { type OwedParty, owed_for_party, owed_total } from "../pg/queries/owed";
import { refund_failed_ref } from "../pg/queries/owed-refund";
import { type ITake, take_add, take_undo, takes_of } from "../pg/queries/take";
import { donations } from "../pg/schema/donation";
import { loss_logs } from "../pg/schema/revenue";
import {
  fee_processing_usd,
  past_cut,
  referrer_of,
  scaled,
  share_of_net,
  void_loss_id,
} from "./plan";
import {
  type IRoutedRefundFailed,
  load_reversible,
  type Rail,
  routed_refund_failed,
  type Unreversible,
} from "./reverse";
import {
  credit_parts,
  gift_dists_locked,
  grant_went_out,
  type LockedDist,
  owable_part,
} from "./share";
import { move_owed, type OwedMove, taken_of } from "./takes";

export interface RefundFailed {
  donation_id: string;
  rail: Rail;
  /** the refund that failed: its provider id, the take it is on record
   * under and what each credit answers to */
  refund_id: string;
}

export type RefundFailedResult =
  /** each party's part of what the refund recorded is credited back.
   * `credited`: one line per party's row. `donation_status`: the gift as it
   * stays; a reversed one is not re-settled */
  | {
      status: "credited";
      donation_status: IDonation["status"];
      credited: string[];
    }
  /** as `credited`, but some dist's reversal or partial refund took nothing
   * on record to credit: its money came out of the npo's balances or pending
   * payout, or ops adjusted it by hand. `by_hand`: one line per such dist,
   * for ops to undo */
  | {
      status: "by_hand";
      donation_status: IDonation["status"];
      credited: string[];
      by_hand: string[];
    }
  /** the gift has none of the refund on record (it failed before an event
   * recorded it, or a run before this one credited it back): nothing
   * credited, and the refund kept on record as failed, so no later event
   * adds it. `routed`, when present: what a routed dist's transfer had
   * taken for it all the same, credited back or left to ops */
  | {
      status: "not_recorded";
      donation_status: IDonation["status"];
      routed?: IRoutedRefundFailed;
    }
  | Extract<Unreversible, { status: "failed" }>;

/**
 * a refund that failed after it succeeded: the donor got nothing back, so
 * its take is undone and each party's row is credited back what the takes
 * owed with it less what they owe without it. what was already recovered of
 * it becomes due back. a reversed gift is not re-settled: what its reversal
 * took outside the ledger is ops' to undo by hand.
 *
 * safe to rerun: a redelivery credits nothing more.
 */
export async function refund_failed(
  r: RefundFailed
): Promise<RefundFailedResult> {
  const loaded = await load_reversible(r.donation_id, r.rail);
  if (loaded.status === "failed") return loaded;
  const { don } = loaded;
  const { events, ...res } = await credit_failed(r, don);
  await push_events(events);
  // after the commit: a provider round-trip under the gift's lock would hold
  // it, and a redelivery finds the refund undone and lands here again
  const routed = await routed_refund_failed(r.rail, don.id, r.refund_id);
  if (res.status === "not_recorded") {
    return routed.credited.length + routed.by_hand.length > 0
      ? { ...res, routed }
      : res;
  }
  const credited = [...res.credited, ...routed.credited];
  const by_hand = [
    ...(res.status === "by_hand" ? res.by_hand : []),
    ...routed.by_hand,
  ];
  return by_hand.length > 0
    ? { ...res, status: "by_hand", credited, by_hand }
    : { ...res, status: "credited", credited };
}

/** `events`: the partner event's pushes, to send after the commit */
async function credit_failed(
  r: RefundFailed,
  don: IDonation
): Promise<
  (
    | Exclude<RefundFailedResult, { status: "not_recorded" | "failed" }>
    | Omit<Extract<RefundFailedResult, { status: "not_recorded" }>, "routed">
  ) & { events: IMsg[] }
> {
  const now = new Date().toISOString();

  return db.transaction(async (tx) => {
    await donation_lock(tx, don.id);
    const ds = await gift_dists_locked(tx, don.id);
    const [cur] = await tx
      .select({ status: donations.status })
      .from(donations)
      .where(eq(donations.id, don.id));
    // the column is text; its check holds it to the statuses
    const donation_status = (cur?.status ?? don.status) as IDonation["status"];
    const before = await takes_of(tx, don.id);
    const take = before.find(
      (t) =>
        t.ref === r.refund_id && t.kind === "refund" && t.status === "active"
    );
    if (!take) {
      // put on record undone, so an event that read it before it failed
      // finds it and adds nothing; undone from the start, its part is never
      // read
      await take_add(tx, {
        donation_id: don.id,
        ref: r.refund_id,
        kind: "refund",
        share: 1,
        status: "undone",
      });
      return { status: "not_recorded", donation_status, events: [] };
    }
    await take_undo(tx, don.id, take.ref);
    const after = await takes_of(tx, don.id);
    const moves = is_reversed(donation_status)
      ? await credit_reversed(tx, {
          donation_id: don.id,
          ds,
          take,
          from: taken_of(before),
          to: taken_of(after),
          now,
        })
      : await move_owed(tx, {
          donation_id: don.id,
          ds: ds.filter((d) => d.status === "settled"),
          before,
          after,
          src: { source: "refund", source_ref: take.ref },
          now,
        });
    // with no take left the donor got nothing back, so the platform lost
    // nothing on the payout; a take still active, such as a lost dispute's
    // reversal or the other half of two half-refunds, keeps the loss it
    // booked, cut to the share the donor still got back
    const [was_taken, now_taken] = [taken_of(before), taken_of(after)];
    for (const d of ds.filter(is_void_loss)) {
      if (now_taken > 0) {
        await shrink_void_loss(tx, d, now_taken / was_taken);
      } else {
        await tx.delete(loss_logs).where(eq(loss_logs.id, void_loss_id(d.id)));
      }
    }
    const owing = new Set(
      moves.flatMap((m) =>
        m.was && "npo_id" in m.party ? [m.party.npo_id] : []
      )
    );
    const by_hand = ds.flatMap((d) => {
      const hands = [taken_by_hand(d, owing.has(d.to_id)), cut_short(d, after)];
      return hands.flatMap((hand) =>
        hand ? [`dist ${d.id} to ${dist_npo(d)}: ${hand}`] : []
      );
    });

    const credited: string[] = [];
    for (const { party, was, row, credited: back, wanted } of moves) {
      if (!was || !row) continue;
      const short =
        wanted -
        (owed_total(was) - was.credited_back_usd - was.written_off_usd);
      if (was.written_off_usd > 0 && short > 0.005) {
        const logs = await write_off_logs(tx, don.id, party);
        // a write-off's loss log is keyed `write_off:<its entry's ref>`
        const entries = logs.map((l) => l.replace(/^write_off:/, ""));
        by_hand.push(
          `${party_name(party, ds)}: $${humanize(Math.min(short, was.written_off_usd))} of the refund's share was written off, so not credited back; reverse by hand owed row ${was.id}'s write-off ${entries.join(", ")}, which still nets it off what a later refund records, and its loss log ${logs.join(", ")}`
        );
      }
      credited.push(
        `$${humanize(back)} credited back to ${party_name(party, ds)}; outstanding now $${humanize(row.outstanding_usd ?? 0)}`
      );
    }
    const events = await emit_reversal_event(tx, {
      donation_id: don.id,
      type: "payment.refund_failed",
      kind: "refund_failed",
      ref: take.ref,
      share: take.share,
    });
    return by_hand.length > 0
      ? { status: "by_hand", donation_status, credited, by_hand, events }
      : { status: "credited", donation_status, credited, events };
  });
}

/** a void payout's loss, booked for the whole gift, cut to `ratio` of itself
 * once part of the refunds that reversed it failed: the donor got back only
 * that much of the cash share and fees the loss counted */
async function shrink_void_loss(tx: DbOrTx, d: LockedDist, ratio: number) {
  if (ratio >= 1) return;
  const id = void_loss_id(d.id);
  const [log] = await tx.select().from(loss_logs).where(eq(loss_logs.id, id));
  if (!log) return;
  const npo_amount = scaled(log.npo_amount, ratio);
  const fees_bg = scaled(log.fees_bg, ratio);
  const fees_processing = scaled(log.fees_processing, ratio);
  await tx
    .update(loss_logs)
    .set({
      npo_amount,
      fees_bg,
      fees_processing,
      amount: npo_amount + fees_bg + fees_processing,
    })
    .where(eq(loss_logs.id, id));
}

/** the loss logs the party's write-offs of its row on the gift booked */
async function write_off_logs(tx: DbOrTx, donation_id: string, p: OwedParty) {
  const rows = await tx
    .select({ id: loss_logs.id })
    .from(loss_logs)
    .where(
      and(
        eq(loss_logs.donation_id, donation_id),
        eq(loss_logs.type, "write_off"),
        "npo_id" in p
          ? eq(loss_logs.npo_id, p.npo_id)
          : "referrer_user" in p
            ? eq(loss_logs.referrer_user, p.referrer_user)
            : eq(loss_logs.referrer_npo, p.referrer_npo)
      )
    )
    .orderBy(loss_logs.date);
  return rows.map((l) => l.id);
}

/** on a reversed gift, credits each party back what the failed refund's
 * share recorded, under the refund */
async function credit_reversed(
  tx: DbOrTx,
  c: {
    donation_id: string;
    ds: LockedDist[];
    take: ITake;
    from: number;
    to: number;
    now: string;
  }
) {
  const moves: OwedMove[] = [];
  for (const { party, received, fee } of reversed_parts(c.ds, c.from, c.to)) {
    const was = await owed_for_party(c.donation_id, party, tx);
    if (!was) continue;
    const row = await credit_parts(
      tx,
      was,
      { donation_id: c.donation_id, party, now: c.now },
      [
        ["refund_failed", received, refund_failed_ref(c.take.ref)],
        ["refund_failed_fee", fee, `refund_failed_fee:${c.take.ref}`],
      ]
    );
    moves.push({
      party,
      was,
      row,
      credited: row.credited_back_usd - was.credited_back_usd,
      wanted: received + fee,
    });
  }
  return moves;
}

/** on a reversed gift, what each party owes for the share `from` that its
 * reversal recorded, less what it owes for the share `to` left without the
 * failed refund: each dist the reversal left owed (a shortfall, less the cash
 * a cancelled payout took back), and each commission it found paid. a
 * dist's own figures fall by the shares past its rebook's cut (`past_cut`) */
function reversed_parts(ds: LockedDist[], from: number, to: number): Part[] {
  const fall = (x: number, f = from, t = to) => scaled(x, f) - scaled(x, t);
  const parts = new Map<string, Part>();
  const add = (p: Part) => {
    const key = JSON.stringify(p.party);
    const was = parts.get(key);
    parts.set(
      key,
      was
        ? { ...p, received: was.received + p.received, fee: was.fee + p.fee }
        : p
    );
  };
  for (const d of ds) {
    if (d.refund_status === "loss") {
      const cut = d.refunds_cut_share;
      const [f, t] = [past_cut(cut, from), past_cut(cut, to)];
      add({
        party: { npo_id: d.to_id },
        received: fall(
          d.net - cash_recovered(d),
          share_of_net(cut, f),
          share_of_net(cut, t)
        ),
        // a void payout's cash share owes no part of the card fee
        fee: fall(
          fee_processing_usd(d),
          f * owable_part(d),
          t * owable_part(d)
        ),
      });
    }
    const c = d.commission;
    // paid, or left `refunded_loss` by a reversal that found it paid or
    // claimed by a transfer
    if (c?.status === "paid" || c?.status === "refunded_loss") {
      add({ party: referrer_of(c), received: fall(c.amount), fee: 0 });
    }
  }
  return [...parts.values()];
}

interface Part {
  party: OwedParty;
  /** what the failed refund recorded the party as receiving, and its card fee */
  received: number;
  fee: number;
}

const dist_npo = (d: LockedDist) =>
  `${d.to_name || "its npo"} (npo ${d.to_id})`;

const party_name = (p: OwedParty, ds: LockedDist[]) => {
  if (!("npo_id" in p)) {
    return `referrer ${"referrer_user" in p ? p.referrer_user : p.referrer_npo}`;
  }
  const d = ds.find((x) => x.to_id === p.npo_id);
  return d ? dist_npo(d) : `npo ${p.npo_id}`;
};

/** the cash share a loss reversal left off the owed row: taken back by
 * cancelling the dist's unsent payout, or never paid by its void one */
const cash_recovered = (d: LockedDist) =>
  d.refund_status === "loss" &&
  (d.payout_type === "refunded" || d.payout_type === "void")
    ? (d.cash_pct / 100) * d.net
    : 0;

/**
 * what the npo of a dist rebooked pooled after a refused transfer is short
 * once the gift's takes fall below the refunds and lost disputes that rebook
 * cut off its net: the cut stays off the booking, and nothing on record gives
 * it back. every take counts, as `owed_targets` takes the cut off them all
 */
function cut_short(d: LockedDist, after: ITake[]): string | null {
  const cut = d.refunds_cut_share;
  if (!cut) return null;
  const taken = taken_of(after);
  if (taken >= cut) return null;
  const what = `its pooled rebook after stripe refused its transfer booked its net less ${humanize(cut * 100)}% of the charge, its refunds sent and disputes lost by then, and with this refund failed the gift's refunds and disputes take less than that`;
  // a cut of the whole charge booked nothing, so no net is left to size it by
  if (cut >= 1) {
    return `${what}: the npo is short its whole routed share; pay it by hand`;
  }
  const short =
    Math.round((d.settled_net ?? d.net) * (cut - taken) * 100) / 100;
  return `${what}: the npo is short $${humanize(short)}; pay it by hand`;
}

/** a reversal of a dist whose payout is void: a loss for its void cash share */
const is_void_loss = (d: LockedDist) =>
  d.refund_status === "loss" && d.payout_type === "void";

/** what of the dist the refund moved outside the ledger, for ops to undo; a
 * routed dist's is its transfer's, which `routed_refund_failed` words.
 * `npo_owes`: the npo has a row on the gift, which the credit back answers */
function taken_by_hand(d: LockedDist, npo_owes: boolean): string | null {
  if (d.routed) return null;
  if (d.status === "settled") {
    return grant_went_out(d)
      ? null
      : "its partial refund recorded nothing while its grant hadn't gone out, so undo any hand adjustment made for it";
  }
  if (d.refund_status === "completed") {
    return "its reversal took it back from the npo's balances or pending payout; re-settle it by hand";
  }
  // owing nothing, the npo's savings and investment shares were taken from
  // its balances (`calc_refund_plan`); its void cash share was never there
  if (is_void_loss(d) && !npo_owes && d.cash_pct < 100) {
    return "its reversal took its savings and investment shares back from the npo's balances; re-settle them by hand";
  }
  return d.payout_type === "refunded" && cash_recovered(d) > 0
    ? "its reversal cancelled its unsent payout; re-settle that by hand"
    : null;
}

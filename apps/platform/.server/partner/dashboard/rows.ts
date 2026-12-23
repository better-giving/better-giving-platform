import { mask_string } from "#/helpers/mask-string";
import type { IBalanceTx } from "@/balance-txs";
import type { IBapp } from "@/banking";
import {
  BANK_DETAILS,
  deposit_memo,
  memo_name,
  type TDepositAccount,
} from "@/deposit";
import { type IAllocation, is_cancelled_duplicate } from "@/donations";
import { group_by_category, type IComposition } from "@/nav/interfaces";
import type { IPerformance } from "@/nav/performance";
import type { HeldRail, IHeldMoney, IPayout } from "@/payouts";
import type { TPayoutTo } from "@/payouts/payout-to";
import { CHARGED_BACK, grant_state } from "@/payouts/wise-path";
import type { IPayout as IReferralPayout } from "@/referrals/interface";
import type {
  INpoSent,
  TSentStanding,
  TUnsentKind,
} from "@/stripe-connect/sent";
import type { V2RecipientAccount } from "@/wise";
import { usd_minor } from "../../connector/money";
import type { GrantLine } from "../../payouts/grant-lines";
import type { IHoldFlags } from "../../payouts/hold-flags";
import type { HeldRails } from "../../payouts/payouts-page";
import type { INpoDonation } from "../../pg/queries/dist";
import type { IOwedHistoryRow } from "../../pg/queries/owed-history";
import type { IReturnedPayouts } from "../../pg/queries/payout";

/** the answers' row shapes: each carries what its page's table renders for a
 * person signed in through the site, money in integer USD minor units */

const SOURCE = {
  donation: "donation",
  liq: "savings",
  lock: "investments",
} as const;

export interface IPayoutRow {
  id: string;
  date: string;
  amount_minor: number;
  source: (typeof SOURCE)[keyof typeof SOURCE];
  /** the masked source id the table's From column shows */
  reference: string;
  status: IPayout["type"];
  /** settled only */
  settled_date?: string;
  /** bounced only: its transfer was charged back for good */
  charged_back?: boolean;
}

export const payout_row = (p: IPayout): IPayoutRow => ({
  id: p.id,
  date: p.date,
  amount_minor: usd_minor(p.amount),
  source: SOURCE[p.source],
  reference: mask_string(p.source_id, 4),
  status: p.type,
  ...(p.type === "settled" &&
    p.settled_date && { settled_date: p.settled_date }),
  ...(p.type === "bounced" && { charged_back: !!p.charged_back }),
});

export interface IGrantRow {
  id: string;
  date: string;
  amount_minor: number;
  /** how the grants table reads the transfer (`grant_state`) */
  status: ReturnType<typeof grant_state>;
  /** bounced and charged back for good */
  charged_back: boolean;
  /** only when the run recovered or paid back anything owed */
  deductions?: {
    gross_minor: number;
    net_minor: number;
    items: {
      owed_id: string;
      donation_id: string;
      gift_date: string;
      gift_amount: number;
      gift_currency: string;
      /** negative: paid back to the nonprofit */
      amount_minor: number;
    }[];
  };
}

export const grant_row = (g: GrantLine): IGrantRow => {
  const status = grant_state(g);
  return {
    id: g.id,
    date: g.date,
    amount_minor: usd_minor(g.amount),
    status,
    charged_back: status === "bounced" && g.status === CHARGED_BACK,
    ...(g.run && {
      deductions: {
        gross_minor: usd_minor(g.run.gross),
        net_minor: usd_minor(g.run.net),
        items: g.run.deductions.map((d) => ({
          owed_id: d.owed_id,
          donation_id: d.donation_id,
          gift_date: d.gift_date,
          gift_amount: d.gift_amount,
          gift_currency: d.gift_currency,
          amount_minor: usd_minor(d.usd),
        })),
      },
    }),
  };
};

export const owed_row = (r: IOwedHistoryRow) => ({
  id: r.id,
  donation_id: r.donation_id,
  gift_date: r.gift_date,
  gift_amount: r.gift_amount,
  gift_currency: r.gift_currency,
  source: r.source,
  recorded_at: r.recorded_at,
  state: r.state,
  received_minor: usd_minor(r.received_usd),
  fee_processing_minor: usd_minor(r.fee_processing_usd),
  fee_dispute_minor: usd_minor(r.fee_dispute_usd),
  credited_back_minor: usd_minor(r.credited_back_usd),
  credited_back_at: r.credited_back_at,
  refund_failed_minor: usd_minor(r.refund_failed_usd),
  dispute_won_minor: usd_minor(r.dispute_won_usd),
  written_off_minor: usd_minor(r.written_off_usd),
  written_off_at: r.written_off_at,
  outstanding_minor: usd_minor(r.outstanding_usd),
  recoveries: r.recoveries.map((l) => ({
    amount_minor: usd_minor(l.usd),
    at: l.at,
  })),
});

export const returned_row = (r: IReturnedPayouts | null) =>
  r && {
    count: r.count,
    total_minor: usd_minor(r.total),
    latest_date: r.latest_date,
  };

export const payout_to_row = (to: TPayoutTo) => to;

/** the gift split under the names the dashboard's balances use: cash is
 * paid out as grants, liq saved, lock invested */
export const allocation_row = (a: IAllocation) => ({
  grants_pct: a.cash,
  savings_pct: a.liq,
  investments_pct: a.lock,
});

/** the one hold the dashboard speaks of, in the order its notices pick */
export const hold_row = (f: IHoldFlags) => {
  if (f.awaiting_repair) {
    return {
      kind: "awaiting_repair" as const,
      amount_minor: usd_minor(f.awaiting_repair.amount),
      date: f.awaiting_repair.date,
    };
  }
  if (f.charged_back) {
    return {
      kind: "charged_back" as const,
      amount_minor: usd_minor(f.charged_back.amount),
      date: f.charged_back.date,
    };
  }
  if (f.bounce_hold) return { kind: "bounced" as const };
  if (f.return_hold) return { kind: "returned" as const };
  return null;
};

export const held_row = (money: IHeldMoney, rails: HeldRails) => ({
  total_minor: usd_minor(money.total),
  ...(money.net !== undefined && { net_minor: usd_minor(money.net) }),
  by_rail: money.by_rail.map((r) => ({
    rail: r.rail satisfies HeldRail,
    amount_minor: usd_minor(r.amount),
  })),
  items: money.items.map((i) => ({
    rail: i.rail,
    date: i.date,
    amount_minor: usd_minor(i.amount),
  })),
  rails,
});

const standing_row = (s: TSentStanding) =>
  s.kind === "partial"
    ? { kind: s.kind, reversed_minor: usd_minor(s.reversed) }
    : { kind: s.kind };

export const sent_row = (s: INpoSent) => ({
  items: s.items.map((t) => ({
    id: t.id,
    date: t.date,
    amount_minor: usd_minor(t.amount),
    standing: standing_row(t.standing),
  })),
  truncated: s.truncated,
  unsent: s.unsent.map((t) => ({
    id: t.id,
    date: t.date,
    amount_minor: usd_minor(t.amount),
    kind: t.kind satisfies TUnsentKind,
  })),
  unsent_truncated: s.unsent_truncated,
  on_stripe: s.on_stripe,
  connected: s.connected,
});

/** a balance tx as the savings and investments tables read it, from the
 * page's account (`row_meta`) */
export type TxKind =
  | "donation"
  | "interest"
  | "dividend"
  | "refund"
  | "grant"
  | "adjustment"
  | "transfer";

export const ACCOUNT = { liq: "savings", lock: "investments" } as const;

/** what a balance tx was, which way it moved the balance, and the reference
 * its page shows */
export const tx_kind = (
  t: Pick<
    IBalanceTx,
    | "id"
    | "account"
    | "account_other"
    | "account_other_id"
    | "bal_begin"
    | "bal_end"
  >
): { kind: TxKind; in: boolean; ref: string | null } => {
  const rises = t.bal_end - t.bal_begin > 0;
  switch (t.account_other) {
    case "donation":
      return { kind: "donation", in: true, ref: t.account_other_id };
    case "interest":
      return { kind: "interest", in: true, ref: t.id };
    case "dividend":
      return { kind: "dividend", in: true, ref: t.account_other_id };
    case "refund":
      return { kind: "refund", in: false, ref: t.account_other_id };
    case "grant":
      // the savings table names the tx, the investments one the grant
      return {
        kind: "grant",
        in: false,
        ref: t.account === "lock" ? t.account_other_id : t.id,
      };
    case "adjustment":
      return { kind: "adjustment", in: rises, ref: t.id };
    default:
      return {
        kind: "transfer",
        in: rises,
        ref: rises ? t.account_other_id : t.id,
      };
  }
};

export const balance_tx_row = (t: IBalanceTx) => {
  const m = tx_kind(t);
  return {
    id: t.id,
    date: t.date_updated,
    status: t.status,
    account: t.account === "lock" ? ACCOUNT.lock : ACCOUNT.liq,
    kind: m.kind,
    /** the other account for a transfer, `grant` for a grant */
    other:
      m.kind === "transfer"
        ? t.account === "lock"
          ? ACCOUNT.liq
          : ACCOUNT.lock
        : m.kind === "grant"
          ? ("grant" as const)
          : null,
    direction: m.in ? ("in" as const) : ("out" as const),
    amount_minor: usd_minor(t.amount),
    reference: mask_string(m.ref ?? undefined, 4),
  };
};

export const method_row = (b: IBapp) => ({
  id: String(b.id),
  summary: b.bank_summary,
  status: b.status,
  rejection_reason: b.rejection_reason || null,
  created_at: b.date_created,
  updated_at: b.updated_at ?? b.date_created,
  has_statement: !!b.bank_statement_url,
});

/** a bank account asked for over the api, still waiting on its member; the
 * recipient id and the statement stay out of it, and of who asked only
 * whether it was `viewer` (the calling member's email) */
export const application_row = (
  r: {
    id: string;
    bank_summary: string;
    created_at: string;
    expires_at: string;
    requested_by: string;
  },
  viewer: string
) => ({
  id: r.id,
  summary: r.bank_summary,
  status: "awaiting_confirmation" as const,
  created_at: r.created_at,
  expires_at: r.expires_at,
  requested_by_me: r.requested_by === viewer,
});

export const account_row = (a: V2RecipientAccount) => ({
  currency: a.currency,
  country: a.country,
  recipient_name: a.name?.fullName ?? null,
  account_type: a.type,
  legal_entity_type: a.legalEntityType,
  fields: (a.displayFields ?? []).map(({ label, value }) => ({ label, value })),
});

/** a referred nonprofit's gift as the earnings table shows it: never the donor */
export const earning_row = (d: INpoDonation) => ({
  id: d.id,
  date: d.date_created,
  nonprofit: { id: d.to_id, name: d.to_name },
  status: is_cancelled_duplicate(d.donation_status, d.status)
    ? ("cancelled" as const)
    : d.status === "refunded"
      ? ("refunded" as const)
      : ("pending" as const),
});

export const referral_payout_row = (p: IReferralPayout) => ({
  id: p.id,
  date: p.date,
  amount_minor: usd_minor(p.amount),
  // a returned transfer keeps its transfer_id, so its stored wise state
  // (`RETURNED` in payouts/wise-states) is read first; paid_minor leaves it out
  status: p.error
    ? ("error" as const)
    : p.status === "returned"
      ? ("returned" as const)
      : p.transfer_id
        ? ("paid" as const)
        : ("recovered" as const),
  ...(p.error && { error: p.error }),
});

/** the deposit panel: the account to wire to and the memo that files it */
export const deposit_row = (
  npo: { id: number; name: string | null },
  account: TDepositAccount
) => ({
  memo: deposit_memo(memo_name(npo.name), npo.id, account),
  bank: { ...BANK_DETAILS },
});

/** the investments card's pie: each category's share of the fund, in percent.
 * the fund's own value is everyone's money, so it stays out */
export const composition_row = (composition: IComposition, value: number) =>
  group_by_category(composition, value)
    .filter((g) => g.pct > 0)
    .map((g) => ({ category: g.category, pct: g.pct }));

/** a withdrawal is in whole cents, so taking everything out can leave a
 * fraction of one behind. a holding worth this or less counts as none */
const LEFTOVER_MINOR = 1;

/** the investments card's return and its chart. a nonprofit holding nothing
 * now has no return to state, and one that held nothing at any point has no
 * chart to draw */
export const performance_row = ({ points, total_return }: IPerformance) => {
  const rows = points.map((p) => ({
    date: p.date,
    value_minor: usd_minor(p.perf || 0),
    invested_minor: usd_minor(p.invested),
  }));
  const holds = (row?: { value_minor: number }) =>
    !!row && row.value_minor > LEFTOVER_MINOR;
  return {
    total_return: holds(rows.at(-1)) ? total_return : null,
    points: rows.some(holds) ? rows : [],
  };
};

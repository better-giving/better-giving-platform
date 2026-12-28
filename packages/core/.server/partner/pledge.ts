import { ADDRESS_LINES, EIN, LEGAL_NAME } from "@better-giving/brand";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { BROKERAGE, emails } from "@/constants/common";
import type { IDonation, IDonationSettled, IStock } from "@/donations";
import type { IMsg } from "@/queue/types";
import {
  donation_settle_state_locked,
  donation_update,
} from "../pg/queries/donation";
import type { DbOrTx } from "../pg/queries/helpers";
import { npo_get_locked } from "../pg/queries/npo";
import { donations } from "../pg/schema/donation";
import { npos } from "../pg/schema/npo";
import {
  type IPartnerAmount,
  type IPartnerPledge,
  partner_payments,
} from "../pg/schema/partner";
import { restate_amount } from "./events";
import { emit_payment_event } from "./payment-events";
import { PLEDGE_METHODS, type PledgeMethod } from "./payment-schema";

/** the donation `via` of each pledge method */
export const PLEDGE_VIA: Record<PledgeMethod, string> = {
  stock: "stocks",
  ira_qcd: "ira_qcd",
  check: "cheque",
};

/** what the donor writes on the check, for staff to find the pledge by. the
 * reference comes first: a memo line can be too short for the whole name */
async function memo_of(
  db: DbOrTx,
  npo_id: number,
  reference: string
): Promise<string> {
  const [npo] = await db
    .select({ name: npos.name })
    .from(npos)
    .where(eq(npos.id, npo_id));
  // a pledge sent with no reference has the nonprofit's or campaign's name
  return !npo || npo.name === reference
    ? reference
    : `${reference}, ${npo.name}`;
}

/** the pledge with where to send it, as `POST /payments` answers it. added on
 * every send and never kept, so a repeat carries the details as they are now */
export const transfer_of = async (
  db: DbOrTx,
  npo_id: number,
  { method, ...pledge }: IPartnerPledge
) => ({
  ...pledge,
  contact_email: emails.hi,
  ein: EIN,
  ...(method === "stock"
    ? {
        deliver_to: BROKERAGE.deliver_to,
        dtc_number: BROKERAGE.dtc,
        account_number: BROKERAGE.account_no,
        account_name: LEGAL_NAME,
      }
    : { payee_name: LEGAL_NAME, mailing_address: [...ADDRESS_LINES] }),
  ...(method === "check" && {
    memo: await memo_of(db, npo_id, pledge.reference),
  }),
});

export interface IPledgeRow {
  pledge: IPartnerPledge;
  amount: IPartnerAmount;
}

/** what the donor of donation `donation_id` pledged; null for a donation that
 * is no pledge */
export async function pledge_get(
  db: DbOrTx,
  donation_id: string
): Promise<IPledgeRow | null> {
  const [row] = await db
    .select({
      response: partner_payments.response,
      amount: partner_payments.amount,
    })
    .from(partner_payments)
    .where(eq(partner_payments.donation_id, donation_id));
  return row?.response?.pledge
    ? { pledge: row.response.pledge, amount: row.amount }
    : null;
}

/** whether a pledge was ever made. an answer is kept with its donation, so a
 * claim that has none is no pledge yet */
export async function has_pledges(db: DbOrTx): Promise<boolean> {
  const [row] = await db
    .select({ id: partner_payments.donation_id })
    .from(partner_payments)
    .where(
      and(
        inArray(partner_payments.method, [...PLEDGE_METHODS]),
        isNotNull(partner_payments.response)
      )
    )
    .limit(1);
  return !!row;
}

/** `usd` split between the gift and the contribution as the donor pledged
 * them: a stock's by shares, an IRA gift's or a check's by its amounts */
export function pledge_amount(
  { pledge, amount }: IPledgeRow,
  usd: number
): IPartnerAmount {
  const cents = Math.round(usd * 100);
  if (pledge.method !== "stock") return restate_amount(amount, cents);
  const contribution = Number(pledge.contribution_shares ?? 0);
  return restate_amount(
    { ...amount, gift: Number(pledge.shares) - contribution, contribution },
    cents
  );
}

interface IReceived {
  /** what arrived, in usd */
  usd: number;
  /** iso, when it arrived */
  received_at: string;
  sttl_id: string;
  /** iso, when staff record it */
  now: string;
  reference: string;
  /** the shares that arrived, which can differ from the pledged ones */
  stock?: IStock;
}

/** the pledge's donation as it reads once `got` is recorded on it. the day it
 * arrived becomes the donation's own date, which the receipt prints */
export function settled_pledge(
  don: IDonation,
  row: IPledgeRow,
  got: IReceived
): IDonationSettled {
  const parts = pledge_amount(row, got.usd);
  return {
    ...don,
    status: "settled",
    created_at: got.received_at,
    updated_at: got.now,
    via_extra: got.reference,
    stock: got.stock,
    amount: {
      base: parts.gift / 100,
      tip: parts.contribution / 100,
      fee_allowance: 0,
    },
    settlement: {
      id: got.sttl_id,
      date: got.now,
      currency: "USD",
      net: got.usd,
      fee: 0,
    },
  };
}

export type PledgeSettled =
  /** `events` are the pushes to send after the commit */
  | { kind: "settled"; events: IMsg[] }
  /** this settlement is on record already */
  | { kind: "replayed" }
  /** another settlement came first */
  | { kind: "closed" };

/** records `next` (`settled_pledge`) on the pledge's donation and its partner
 * payment, and tells the site */
export async function settle_pledge(
  tx: DbOrTx,
  row: IPledgeRow,
  next: IDonationSettled
): Promise<PledgeSettled> {
  const state = await donation_settle_state_locked(tx, next.id);
  if (state?.status !== "intent") {
    return {
      kind: state?.sttl_id === next.settlement.id ? "replayed" : "closed",
    };
  }
  // the nonprofit before its site's event, the order every settlement locks in
  await npo_get_locked(tx, Number(next.to_id));
  await donation_update(tx, next.id, {
    status: next.status,
    amount: next.amount,
    via_extra: next.via_extra,
    stock: next.stock,
    settlement: next.settlement,
  });
  await tx
    .update(donations)
    .set({ created_at: next.created_at })
    .where(eq(donations.id, next.id));
  await tx
    .update(partner_payments)
    .set({ amount: pledge_amount(row, next.settlement.net) })
    .where(eq(partner_payments.donation_id, next.id));
  const events = await emit_payment_event(tx, {
    donation_id: next.id,
    type: "payment.settled",
  });
  return { kind: "settled", events };
}

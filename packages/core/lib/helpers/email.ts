import {
  APP_NAME,
  type donation_receipt,
  type IAmount,
  type IDonor,
} from "emails";
import { bank_transfer_name, is_pledged_check } from "../donations/helpers";
import type { IDonation } from "../donations/interfaces";
import { stock_text } from "../donations/stock";
import type { TFrequency } from "../schemas";
import { to_pretty_utc, to_utc_day } from "./date";
import {
  amount_decimals,
  gift_coin,
  is_fiat,
  rd_amount,
  rn2num,
} from "./decimal/utils";

const PLAIN = new Intl.NumberFormat("en-US", {
  useGrouping: false,
  maximumFractionDigits: 20,
});

// a small fee can stringify as 3e-7, hiding the seven places we need to count
const frac_digits = (n: number): number => {
  const s = PLAIN.format(n);
  const dot = s.indexOf(".");
  return dot === -1 ? 0 : s.length - dot - 1;
};

export const to_amount = (
  amount: number,
  amount_usd: number,
  denom: string
): IAmount => {
  return {
    value: is_fiat(denom)
      ? +rd_amount(amount, amount_usd, denom)
      : +gift_coin(amount, denom),
    currency: denom,
    value_usd: rn2num(amount_usd, 2),
  };
};

/** `units` split `n` ways, one leftover unit each to the first shares */
const split_units = (units: number, n: number): number[] => {
  const each = Math.floor(units / n);
  const leftover = units - each * n;
  return Array.from({ length: n }, (_, i) => each + (i < leftover ? 1 : 0));
};

/**
 * `to_amount(amount, amount_usd, denom)` split `n` ways: the token value and
 * the usd value each split in the smallest unit it prints, so both printed
 * figures sum to what the whole prints. the usd figure is split on its own —
 * derived from a token share, it moves by a whole token quantum, a cent or more.
 */
export const to_amount_shares = (
  amount: number,
  amount_usd: number,
  denom: string,
  n: number
): IAmount[] => {
  const whole = to_amount(amount, amount_usd, denom);
  if (n === 1) return [whole];
  const d = Math.max(
    amount_decimals(amount, amount_usd, denom),
    frac_digits(whole.value)
  );
  const scale = 10 ** d;
  // rounded, not truncated: a printed value scaled to its units can land a
  // hair either side of the integer (1.1 * 100 is 110.00000000000001)
  const values = split_units(Math.round(whole.value * scale), n);
  const cents = split_units(Math.round(whole.value_usd * 100), n);

  return values.map((v, i) => ({
    value: v / scale,
    currency: denom,
    value_usd: cents[i]! / 100,
  }));
};

/** a recipient's display fields; who is on the receipt is the recipient id set */
export interface IRecipient {
  id: number;
  name: string;
  receipt_msg?: string | null;
}

export interface IReceiptCtx {
  from: IDonor;
  tax_receipt_id?: string;
  /** the npo id better giving receives gifts under */
  bg_npo_id: number;
  /** the sending environment's origin the receipt's links are built on */
  base_url: string;
  /** the donor's page for the gift on the nonprofit's own site, when it has one */
  gift_url?: string;
  /** settled usd parts in dollars from a hosted site's payment record, so the
   * receipt prints the exact cents the site was told */
  usd_parts?: {
    base: number;
    fee_allowance: number;
    tip: number;
  };
}

type TReceiptDon = Pick<
  IDonation,
  | "id"
  | "to_id"
  | "to_name"
  | "to_type"
  | "created_at"
  | "amount"
  | "upusd"
  | "currency"
  | "program"
  | "via"
  | "source"
  | "stock"
  | "frequency"
>;

/** each frequency as the receipt words it */
const REPEATS: Record<TFrequency, donation_receipt.IData["repeats"]> = {
  "one-time": undefined,
  weekly: "weekly",
  monthly: "monthly",
  annual: "yearly",
};

function coin_difference(whole: number, part: number): number {
  return rn2num(whole - part, Math.max(frac_digits(whole), frac_digits(part)));
}

/**
 * rounding each line separately can leave the sum one unit off. using the
 * remainder for fee coverage keeps the lines equal to the printed total.
 */
const to_remainder = (whole: IAmount, part: IAmount): IAmount => {
  return {
    value: coin_difference(whole.value, part.value),
    currency: whole.currency,
    value_usd: rn2num(whole.value_usd - part.value_usd, 2),
  };
};

/** the fields a gift's receipt and its tip's both carry */
const to_shared = (d: TReceiptDon, ctx: IReceiptCtx) => {
  const is_ira_qcd = d.via === "ira_qcd";
  const is_check = is_pledged_check(d);
  return {
    id: d.id,
    date: to_pretty_utc(d.created_at),
    stock: d.stock && stock_text(d.stock),
    is_securities: d.via === "stocks" && !d.stock,
    is_part_of_sale: d.via === "stocks" && d.amount.tip > 0,
    is_ira_qcd,
    is_check,
    // staff record these with the day they arrived, not the time
    received_on:
      d.stock || is_ira_qcd || is_check ? to_utc_day(d.created_at) : undefined,
    bank_transfer: bank_transfer_name(d.via),
    tax_receipt_id: ctx.tax_receipt_id,
    from: ctx.from,
    base_url: ctx.base_url,
  };
};

/**
 * the gift's receipt: a line per recipient splitting the base, then the fee
 * coverage. a tip is on none of its lines and not in its total: it is a
 * donation to better giving, with a receipt of its own (`to_tip_receipt`)
 */
export const to_receipt = (
  d: TReceiptDon,
  recipient_ids: number[],
  npos: IRecipient[],
  ctx: IReceiptCtx
): donation_receipt.IData => {
  if (recipient_ids.length === 0)
    throw new Error(`no recipients for donation ${d.id}`);
  const by_id = new Map(npos.map((n) => [n.id, n]));
  // the first recipient takes the leftover unit, so the order can't be the query's
  const recipients = [...recipient_ids]
    .sort((a, b) => a - b)
    .map((id) => {
      const npo = by_id.get(id);
      if (!npo) throw new Error(`NPO not found: ${id}`);
      return npo;
    });
  const is_bg = d.to_type === "npo" && +d.to_id === ctx.bg_npo_id;
  const to_name = is_bg ? APP_NAME : d.to_name;
  const { base, fee_allowance } = d.amount;
  const base_usd = ctx.usd_parts ? ctx.usd_parts.base : base / d.upusd;
  const paid = base + fee_allowance;
  const paid_usd = ctx.usd_parts
    ? ctx.usd_parts.base + ctx.usd_parts.fee_allowance
    : paid / d.upusd;
  const shares = to_amount_shares(
    base,
    base_usd,
    d.currency,
    recipients.length
  );
  const lines: donation_receipt.IReceiptLine[] = recipients.map((npo, i) => ({
    kind: "beneficiary",
    // the name the gift was made to; a fund saves none per member
    name: d.to_type === "npo" ? to_name : npo.name,
    amount: shares[i]!,
    msg: npo.receipt_msg ?? undefined,
    program: d.program?.name,
  }));
  const total = to_amount(paid, paid_usd, d.currency);
  if (fee_allowance > 0) {
    lines.push({
      kind: "fee",
      name: APP_NAME,
      amount: to_remainder(total, to_amount(base, base_usd, d.currency)),
    });
  }

  return {
    ...to_shared(d, ctx),
    amount: total,
    to_name,
    is_bg,
    is_fund: d.to_type === "fund",
    gift_url: ctx.gift_url,
    repeats: REPEATS[d.frequency],
    lines,
  };
};

/** The covered fee closes the gift receipt. The contribution takes the
 * remaining coin units so the two receipts add up to the deposit. */
export function direct_coin_parts(
  amount: IDonation["amount"],
  currency: string
): IDonation["amount"] {
  const paid = amount.base + amount.fee_allowance;
  const base = +gift_coin(amount.base, currency);
  const gift = +gift_coin(paid, currency);
  const whole = +gift_coin(paid + amount.tip, currency);
  return {
    base,
    fee_allowance: coin_difference(gift, base),
    tip: coin_difference(whole, gift),
  };
}

/** the receipt for a gift's tip: a donation to better giving, without the
 * employer matching paragraph (`is_tip`) */
export const to_tip_receipt = (
  d: TReceiptDon,
  ctx: IReceiptCtx
): donation_receipt.IData => {
  const { tip } = d.amount;
  const tip_usd = ctx.usd_parts ? ctx.usd_parts.tip : tip / d.upusd;
  const value =
    ctx.usd_parts || is_fiat(d.currency)
      ? tip
      : direct_coin_parts(d.amount, d.currency).tip;
  const amount = to_amount(value, tip_usd, d.currency);
  return {
    ...to_shared(d, ctx),
    amount,
    to_name: APP_NAME,
    is_bg: true,
    is_tip: true,
    lines: [{ kind: "beneficiary", name: APP_NAME, amount }],
  };
};

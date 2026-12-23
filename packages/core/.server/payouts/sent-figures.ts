/** what a payout's provider sent to the nonprofit's bank and what it took out
 * of the payout: the figures a settlement stores and `payout.settled` states */
import { snap, to_units } from "@/helpers/decimal";
import type { ISentFigures } from "../pg/queries/payout";

/** a wise transfer's own figures, in major units, each absent when wise left
 * it out. `source_value` is debited after wise's fee, `target_value` is what
 * wise sends on */
export interface ITransferFigures {
  source_value?: number;
  source_currency?: string;
  target_value?: number;
  target_currency?: string;
}

/** the iso 4217 currencies with no decimals, then those with three. not `Intl`:
 * it follows cldr, which gives HUF and IDR, among others, none */
const NO_DECIMALS = new Set(
  "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split(
    " "
  )
);
const THREE_DECIMALS = new Set("BHD IQD JOD KWD LYD OMR TND".split(" "));
const decimals = (currency: string) =>
  NO_DECIMALS.has(currency) ? 0 : THREE_DECIMALS.has(currency) ? 3 : 2;

/** `value` in whole minor units of `currency`, or null when it isn't a
 * positive count of them */
function minor_units(
  value: number | undefined,
  currency: string | undefined
): number | null {
  if (value === undefined || !currency || !/^[A-Z]{3}$/.test(currency)) {
    return null;
  }
  const n = snap(value * 10 ** decimals(currency));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** what wise sent for a payout of `amount_usd`. the fee is what the debit left
 * of the payout, in usd whatever the bank's currency; into a usd bank it is
 * known only when it and the amount sent add up to the payout */
export function wise_figures(
  amount_usd: number,
  t: ITransferFigures | undefined
): ISentFigures {
  const arrived_minor = minor_units(t?.target_value, t?.target_currency);
  const arrived_currency =
    arrived_minor === null ? null : (t?.target_currency ?? null);
  const debited =
    t?.source_currency === "USD" ? minor_units(t.source_value, "USD") : null;
  const adds_up = t?.target_currency !== "USD" || arrived_minor === debited;
  const fee =
    debited === null || !adds_up ? null : to_units(amount_usd, 2) - debited;
  return {
    arrived_minor,
    arrived_currency,
    fee_minor: fee === null || fee < 0 ? null : fee,
  };
}

/** a settlement's stored figures as `payout.settled` states them */
export const sent_fields = (s: ISentFigures | undefined) => ({
  arrived_amount: s?.arrived_minor ?? null,
  arrived_currency: s?.arrived_currency ?? null,
  fee: s?.fee_minor ?? null,
});

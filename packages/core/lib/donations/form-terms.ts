import { PROCESSING_RATES } from "../constants/common";
import type { DonateMethodId, TFrequency } from "../schemas";

export interface IFeeTerms {
  rate: number;
  flat?: number;
  cap?: number;
}

/** each rail's fee terms, `flat` and `cap` in usd: a checkout in another
 * currency scales them by its rate */
export const fee_terms = {
  stripe: { rate: PROCESSING_RATES.stripe, flat: PROCESSING_RATES.stripe_flat },
  stripe_bank: {
    rate: PROCESSING_RATES.stripe_bank,
    cap: PROCESSING_RATES.stripe_bank_cap,
  },
  paypal: { rate: PROCESSING_RATES.paypal, flat: PROCESSING_RATES.paypal_flat },
  daf: { rate: PROCESSING_RATES.chariot },
  crypto: { rate: PROCESSING_RATES.crypto },
} as const satisfies Record<string, IFeeTerms>;

export const tip_formats = ["10", "15", "20", "custom", "none"] as const;

/** a dollar gift as the forms open on it: $2 at least */
export const usd_option = { code: "USD", min: 2, rate: 1 };

export const all_method_ids: DonateMethodId[] = [
  "stripe",
  "stripe_bank",
  "daf",
  "stocks",
  "ira_qcd",
  "crypto",
];

export const freqs_default: TFrequency[] = ["one-time", "monthly"];

export const freqs_shown = (
  freqs: TFrequency[] | undefined
): TFrequency[] | null => {
  if (!freqs || freqs.length === 0) return freqs_default;
  // hide frequency selector if only one option and it's one-time
  if (freqs.length === 1 && freqs[0] === "one-time") return null;
  return freqs;
};

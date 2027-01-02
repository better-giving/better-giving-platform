import { snap } from "../helpers/decimal";
import { pinned_usdpu } from "./usdpu";
import type { Nowpayments } from "./index";

/** bg's own floor; raises a pair minimum that's lower */
const BG_MIN_USD = 1;
/**
 * 3% allowance:
 * - 0.5% fee
 * - 2.5% spread between our quote and nowpayments' conversion of it
 */
const SPREAD_ALLOWANCE = 1.03;

export interface IDonationQuote {
  /** units of the token: the pair minimum, raised to the bg floor */
  floor: number;
  /** units of the token: `floor` plus the spread allowance; what a donor must enter */
  min: number;
  /** usd per unit of the token, fees excluded: what the donation is valued at */
  usdpu: number;
  /** nowpayments' own usd per unit, spread included: what `price_amount` is priced at */
  price_usdpu: number;
}

/** checkout's floor and minimum for a coin from NOWPayments' pair minimum */
export function checkout_min(pay: { min: number; min_usd: number }): {
  floor: number;
  min: number;
} {
  const floor =
    pay.min_usd >= BG_MIN_USD ? pay.min : (BG_MIN_USD * pay.min) / pay.min_usd;
  return { floor, min: snap(floor * SPREAD_ALLOWANCE) };
}

export async function donation_quote(
  np: Pick<Nowpayments, "min_amount" | "estimate">,
  token_code: string
): Promise<IDonationQuote> {
  const [pay, { usdpu: price_usdpu }] = await Promise.all([
    np.min_amount(token_code),
    np.estimate(token_code),
  ]);
  const { floor, min } = checkout_min(pay);
  return {
    floor,
    min,
    usdpu: pinned_usdpu(token_code) ?? price_usdpu,
    price_usdpu,
  };
}

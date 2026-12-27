import { MIN_DONATION_USD } from "@/constants/common";
import { snap, to_units } from "@/helpers/decimal";
import { currency_precision } from "@/helpers/stripe";
import type { IPartnerAmount } from "../pg/schema/partner";

/** a partner amount counts the smallest unit checkout charges in its currency
 * (`currency_precision`): the cent in usd, the yen in jpy */
export const to_major = (minor: number, currency: string): number =>
  minor / 10 ** currency_precision(currency);

/** the inverse of `to_major`, rounded half up */
export const to_minor = (major: number, currency: string): number =>
  to_units(major, currency_precision(currency));

/** usd for one unit of the currency. `upusd` is what the donation row stores,
 * units for one usd; on a crypto gift those units are the coin's, while the
 * payment itself is in usd */
export const usd_rate = (currency: string, upusd: number): number =>
  currency === "USD" ? 1 : snap(1 / upusd);

/** the four parts in usd cents at `rate`. the total is rounded, then every part
 * but the gift, which takes what is left, so the four add up to the total */
export function in_usd(
  a: IPartnerAmount,
  currency: string,
  rate: number
): IPartnerAmount {
  if (currency === "USD") return { ...a };
  const cents = (minor: number) =>
    to_units(to_major(minor, currency) * rate, 2);
  const gift_fee_cover = cents(a.gift_fee_cover);
  const contribution = cents(a.contribution);
  const contribution_fee_cover = cents(a.contribution_fee_cover);
  const total = cents(
    a.gift + a.gift_fee_cover + a.contribution + a.contribution_fee_cover
  );
  return {
    gift: total - gift_fee_cover - contribution - contribution_fee_cover,
    gift_fee_cover,
    contribution,
    contribution_fee_cover,
  };
}

/** the smallest gift part, in the currency's minor units: `usd` rounded up to a
 * whole unit of the currency, as better.giving's form states it
 * (`to_currencies_fv`) */
export const min_gift_minor = (
  currency: string,
  upusd: number,
  usd = MIN_DONATION_USD
): number => to_minor(Math.ceil(snap(usd * upusd)), currency);

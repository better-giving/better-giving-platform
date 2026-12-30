import { Amount } from "@better-giving/ui";
import type { ReactNode } from "react";
import {
  gift_coin,
  humanize,
  humanize_round,
  is_fiat,
  ru_amount,
} from "@/helpers/decimal";

interface IMoney {
  amount: number;
  currency: string;
  amount_usd?: number | null;
  chips?: ReactNode[];
  classes?: string;
}

/** The app sets gift precision before passing text to the design system's
 * `Amount`. Coin precision is independent of the dollar equivalent. Fiat uses
 * its minor units with an equivalent and two decimals otherwise. */
export function Money({
  amount,
  currency,
  amount_usd,
  chips,
  classes,
}: IMoney) {
  const has_usd = amount_usd != null;
  return (
    <Amount
      value={
        !is_fiat(currency)
          ? gift_coin(amount, currency)
          : has_usd
            ? ru_amount(amount, amount_usd, currency)
            : humanize(amount)
      }
      currency={currency}
      usd={has_usd ? humanize_round(amount_usd, 2) : undefined}
      chips={chips}
      classes={classes}
    />
  );
}

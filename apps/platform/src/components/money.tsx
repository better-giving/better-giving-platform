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

/** Coins keep their precision with or without a dollar equivalent. Fiat uses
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

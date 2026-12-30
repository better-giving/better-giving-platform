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

/** Fiat uses its minor units. A coin keeps the quantity sent, even below one cent. */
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
        !has_usd
          ? humanize(amount)
          : is_fiat(currency)
            ? ru_amount(amount, amount_usd, currency)
            : gift_coin(amount, currency)
      }
      currency={currency}
      usd={has_usd ? humanize_round(amount_usd, 2) : undefined}
      chips={chips}
      classes={classes}
    />
  );
}

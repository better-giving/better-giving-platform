import type { IAmount, IMoney } from "./types";

const PLAIN = new Intl.NumberFormat("en-US", {
  useGrouping: false,
  maximumFractionDigits: 20,
});

/** usd shown with fixed 2-decimal cents; non-usd denoms keep their pre-rounded
 * precision in plain decimal notation (crypto amounts must not be forced to 2
 * decimals or rendered in scientific notation) */
export const format_value = ({ value, currency }: IMoney): string =>
  currency === "USD" ? value.toFixed(2) : PLAIN.format(value);

/** "approx. 52.31 USD": what a non-usd amount is worth */
export const approx_usd = ({ value_usd }: IAmount): string =>
  `approx. ${value_usd.toFixed(2)} USD`;

/** an amount as plain text, for a subject. a body uses `components/amount`,
 * the donation receipt its own `Money` */
export function format_amount(amount: IAmount): string {
  const primary = `${format_value(amount)} ${amount.currency}`;
  if (amount.currency === "USD") return primary;
  return `${primary} (${approx_usd(amount)})`;
}

export const plural = (n: number, unit: string) =>
  `${n.toLocaleString("en-US")} ${unit}${n === 1 ? "" : "s"}`;

/** "$4,000", or "$20.50" when there are cents */
export const format_usd = (n: number): string =>
  n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  });

/** text someone typed, safe in a subject: a line break there would end the
 * header */
export const one_line = (text: string): string =>
  text.replace(/[\s\p{Cc}]+/gu, " ").trim();

/**
 * the span between two iso timestamps, in the largest unit that still reads as
 * a duration a person would say out loud.
 *
 * a template renders the elapsed time rather than the two stamps because the
 * gap is the point — "4 days before the refund" is read at a glance, where two
 * timestamps ask the reader to subtract. rounded down at every unit, so it
 * never overstates the span; anything under a minute, or a `to` that somehow
 * precedes `from`, collapses to the same vague phrase rather than rendering a
 * negative.
 */
export function format_gap(from: string, to: string): string {
  const ms = new Date(to).getTime() - new Date(from).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return "less than a minute";

  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return plural(mins, "minute");

  const hours = Math.floor(mins / 60);
  if (hours < 48) return plural(hours, "hour");

  const days = Math.floor(hours / 24);
  if (days < 60) return plural(days, "day");

  return plural(Math.floor(days / 30), "month");
}

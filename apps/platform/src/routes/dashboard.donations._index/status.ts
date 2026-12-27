import {
  filter_param,
  parse_filter,
  toggle_value,
} from "@better-giving/ui/helpers";
import type { TStatus } from "@/donations";
import { status_label } from "./helpers";

/** what the donor's status filter offers, in display order. `refunded` stands
 * for `refunded_loss` too: both read "Refunded" to a donor */
const KEYS = [
  "settled",
  "refunded",
  "intent",
  "confirmed",
  "created",
  "failed",
  "cancelled",
  "expired",
] as const satisfies readonly TStatus[];

export type StatusKey = (typeof KEYS)[number];

export const STATUS = KEYS.map((value) => ({
  value,
  label: status_label(value),
}));

/** no filter */
export const STATUS_DEFAULT: StatusKey[] = [];

/** the statuses a `?status=` picks; none when it is no filter */
export const parse_status = (raw: string | null | undefined): StatusKey[] =>
  parse_filter(raw, STATUS, STATUS_DEFAULT);

/** a selection as its `?status=`; null when it is no filter */
export const status_param = (selected: readonly StatusKey[]): string | null =>
  filter_param(selected, STATUS, STATUS_DEFAULT);

export const toggle_status = (
  selected: readonly StatusKey[],
  value: StatusKey,
  next: boolean
): StatusKey[] => toggle_value(selected, value, next, STATUS, STATUS_DEFAULT);

/** the `donations.status` values a `?status=` lets through; undefined for all */
export const statuses_of = (
  raw: string | null | undefined
): TStatus[] | undefined => {
  const picked: TStatus[] = parse_status(raw);
  if (picked.length === 0) return undefined;
  return picked.includes("refunded") ? [...picked, "refunded_loss"] : picked;
};

import { endOfDay, format, parseISO } from "date-fns";

export { endOfDay, startOfDay } from "date-fns";

import * as v from "valibot";

/** @see {@link https://date-fns.org/v4.1.0/docs/format} */
export function toPP(date: string | Date) {
  return format(new Date(date), "PP");
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
// local end-of-day stays within 25h ahead of UTC now, including DST fall-back
const MAX_LOCAL_DAY_MS = 25 * 3_600_000;

export const iso_date = (formatter: typeof endOfDay, required?: "required") =>
  v.lazy((x) => {
    if (!x) {
      return required === "required"
        ? v.pipe(v.string(), v.nonEmpty("required"))
        : v.string();
    }

    return v.pipe(
      v.string(),
      v.check(
        (s) => DATE_ONLY.test(s) || ISO_TIMESTAMP.test(s),
        "invalid date"
      ),
      v.transform((s) => ({
        date: parseISO(s),
        date_only: DATE_ONLY.test(s),
      })),
      v.check((p) => !Number.isNaN(p.date.getTime()), "invalid date"),
      v.check(
        (p) =>
          Number.isNaN(p.date.getTime()) ||
          p.date <=
            (p.date_only
              ? endOfDay(new Date())
              : new Date(Date.now() + MAX_LOCAL_DAY_MS)),
        "can't be later than today"
      ),
      // a date-only input picks a local calendar day; a full ISO timestamp
      // already carries its bound and keeps its exact instant on a UTC server
      v.transform((p) =>
        (p.date_only ? formatter(p.date) : p.date).toISOString()
      )
    );
  });

/**
 * calendar day in UTC. the receipt is stamped server-side, so a donation made
 * late in a western evening already reads as the next day there — formatting
 * the same instant in the donor's own zone would print a different date than
 * the document their employer verifies the claim against.
 */
export const to_utc_day = (date: string | Date) =>
  new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(date));

/** month and day in UTC, e.g. "Nov 30" */
export const to_utc_month_day = (date: string | Date) =>
  new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(date));

export const to_pretty_utc = (date: string | Date) => {
  const iso = new Date(date).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} (UTC)`;
};

export const YYYYMMDD = (date: Date | string) => {
  const d = new Date(date);
  return format(d, "yyyyMMdd");
};

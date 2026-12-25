/** the day the nonprofit, donor and referral terms' recovery right starts:
 * the floor `terms_recovery_at` takes, so the cut-off for recording recovery
 * rows begins at midnight in New York (`TERMS_ZONE`) on the later of this day
 * and seven days after `TERMS_POSTED`. the terms pages' "Effective" header
 * dates are their own and do not follow it. */
export const TERMS_RECOVERY_FROM = "2026-10-23";

/** the nonprofit and referral terms print it beside "Eastern Time" as the
 * cut-off's zone, so a zone outside that one needs their wording changed too */
export const TERMS_ZONE = "America/New_York";

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `date`'s midnight in utc, in ms; null when `date` is not a calendar date */
function utc_midnight_of(date: string): number | null {
  const m = CALENDAR_DATE.exec(date);
  if (!m) return null;
  const [y, mo, d] = [m[1], m[2], m[3]].map(Number) as [number, number, number];
  const utc_midnight = Date.UTC(y, mo - 1, d);
  // Date.UTC rolls 2026-02-30 over into march rather than rejecting it
  const day = new Date(utc_midnight);
  if (day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return null;
  return utc_midnight;
}

/** the calendar day the October 2026 terms, which added the recovery right,
 * were posted. section 9(d) makes an amendment effective seven days later
 * unless the posting states a later date. seven days after this posting is
 * `TERMS_RECOVERY_FROM`, so recovery begins at midnight in New York on that
 * day. a later posting date here moves the cut-off, and gifts made before the
 * new cut-off are no longer covered. */
export const TERMS_POSTED = "2026-10-16";

/** `date` plus `days` calendar days; null when `date` is not a calendar date */
export function add_calendar_days(date: string, days: number): string | null {
  const utc_midnight = utc_midnight_of(date);
  if (utc_midnight == null) return null;
  const next = new Date(utc_midnight + days * 86_400_000);
  const y = next.getUTCFullYear();
  const m = String(next.getUTCMonth() + 1).padStart(2, "0");
  const d = String(next.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** whether a donation made at `at` — payment authorized, or the asset
 * received — falls under the recovery cutoff. an unparsable cutoff or
 * instant covers none */
export function recovery_covers(at: string | null | undefined): boolean {
  const cutoff = terms_recovery_at(TERMS_RECOVERY_FROM, TERMS_POSTED);
  if (!cutoff || !at) return false;
  const made = new Date(at).getTime();
  if (Number.isNaN(made)) return false;
  return made >= new Date(cutoff).getTime();
}

/** midnight in New York of the later of `effective` and, when `posted` is a
 * calendar day, seven days after it. a blank `posted` is no second date.
 * null when `effective` is not a calendar date — nothing reaches a party */
export function terms_recovery_at(
  effective: string,
  posted: string
): string | null {
  const floor = terms_effective_at(effective);
  if (!floor) return null;
  const amended_day = posted.trim()
    ? add_calendar_days(posted.trim(), 7)
    : null;
  const amended = amended_day ? terms_effective_at(amended_day) : null;
  if (!amended) return floor;
  return amended > floor ? amended : floor;
}

/** `date`'s midnight in `TERMS_ZONE`, as an ISO instant; null when `date` is
 * not a calendar date */
export function terms_effective_at(date: string): string | null {
  const utc_midnight = utc_midnight_of(date);
  if (utc_midnight == null) return null;
  // utc midnight is the evening before in New York, and its clocks change at
  // 2am, so the offset then is the offset at that night's midnight
  return new Date(utc_midnight - zone_offset_ms(utc_midnight)).toISOString();
}

const long_date = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeZone: "UTC",
});

/** `date` as the terms print it ("October 16, 2026"), the same calendar day
 * in every zone; a non-date comes back as given */
export function terms_date_label(date: string): string {
  const utc_midnight = utc_midnight_of(date);
  return utc_midnight == null ? date : long_date.format(utc_midnight);
}

const zone_clock = new Intl.DateTimeFormat("en-US", {
  timeZone: TERMS_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** how far `TERMS_ZONE`'s wall clock runs ahead of utc at `t` */
function zone_offset_ms(t: number): number {
  const part = Object.fromEntries(
    zone_clock.formatToParts(t).map((p) => [p.type, Number(p.value)])
  );
  const wall = Date.UTC(
    part.year!,
    part.month! - 1,
    part.day!,
    part.hour!,
    part.minute!,
    part.second!
  );
  return wall - t;
}

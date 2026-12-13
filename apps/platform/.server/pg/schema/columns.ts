import { sql } from "drizzle-orm";
import { customType } from "drizzle-orm/pg-core";

// numeric columns return string from driver; domain interfaces expect number.
// .$type<number>() is type-only — still returns strings at runtime.
// customType() provides both type + runtime conversion.
export const numeric_as_number = customType<{
  data: number;
  driverData: string;
  config: { precision: number; scale: number };
  configRequired: true;
}>({
  dataType(config) {
    return `numeric(${config.precision}, ${config.scale})`;
  },
  fromDriver(value: string): number {
    return Number(value);
  },
  toDriver(value: number): string {
    return String(finite(value, "numeric column"));
  },
});

/**
 * numeric stores 'NaN' — passes `> 0` checks and poisons every sum it reaches.
 * raw `sql` params skip `toDriver`, so a delta bound that way calls this itself.
 */
export function finite(value: number, what: string): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${what} needs a finite number, got ${value}`);
  }
  return value;
}

// drizzle's pglite and neon sessions both override the timestamp parsers, so the
// driver hands over postgres text ("2027-09-23 12:55:37.123456+05:30"), never a
// Date. ' ' < 'T', so that text string-compares wrong against toISOString().
// the fraction bypasses Date, which would cut microseconds and break keyset
// cursors fed back as `created_at < cursor`. output carries 3–6 fraction digits
// (postgres trims trailing zeros; padded to 3), so a string compare only orders
// values that differ at the millisecond — compare instants for ordering.
// also reads json's timestamptz form ("2027-09-23T12:55:37.123456+05:30").
export const pg_text_to_iso = (pg: string): string => {
  const iso = pg.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
  const fraction = iso.match(/\.(\d+)/)?.[1] ?? "";
  const whole = iso.replace(/\.\d+/, "");
  const has_offset = /(Z|[+-]\d{2}:\d{2})$/.test(whole);
  const utc = new Date(has_offset ? whole : `${whole}Z`).toISOString();
  return `${utc.slice(0, 19)}.${fraction.padEnd(3, "0")}Z`;
};

// domain interfaces expect a full ISO-8601 UTC string, as Date.toISOString() writes it.
export const timestamp_as_iso = customType<{
  data: string;
  driverData: string | Date;
  config: { withTimezone?: boolean };
}>({
  dataType(config) {
    return config?.withTimezone ? "timestamptz" : "timestamp";
  },
  fromDriver(value: string | Date): string {
    // a driver whose parser override is gone hands over a Date: ms precision, but no throw
    if (value instanceof Date) return value.toISOString();
    return pg_text_to_iso(value);
  },
  toDriver(value: string | Date): string {
    return value instanceof Date ? value.toISOString() : value;
  },
});

// timestamptz with default now(), common pattern
export const timestamptz = (name: string) =>
  timestamp_as_iso(name, { withTimezone: true });

export const timestamptz_now = (name: string) =>
  timestamptz(name)
    .notNull()
    .default(sql`now()`);

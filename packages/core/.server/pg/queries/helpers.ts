import { type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { Db } from "../db";

// tx-or-db: functions accept either a transaction handle or a db instance
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

// keyset pagination
export interface IPage<T> {
  items: T[];
  next?: string;
}

// base64url over utf-8 without `Buffer`: loaders also run in the browser
// test project, which has no node globals
export function encode_cursor(
  key: Record<string, unknown> | undefined
): string | undefined {
  if (!key) return undefined;
  const bytes = new TextEncoder().encode(JSON.stringify(key));
  const bin = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decode_cursor(c?: string): Record<string, unknown> | undefined {
  if (!c) return undefined;
  const bin = atob(c.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function encode_date_cursor(
  date: Date | string | null | undefined
): string | undefined {
  if (!date) return undefined;
  const iso = date instanceof Date ? date.toISOString() : date;
  return btoa(iso).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decode_date_cursor(c?: string): string | undefined {
  if (!c) return undefined;
  return atob(c.replace(/-/g, "+").replace(/_/g, "/"));
}

export function encode_date_id_cursor(
  date: Date | string | null | undefined,
  id: string | null | undefined
): string | undefined {
  if (!date || !id) return undefined;
  const iso = date instanceof Date ? date.toISOString() : date;
  return encode_date_cursor(`${iso}|${id}`);
}

/** keyset filter for lists ordered by `(date DESC, id DESC)`: `id` breaks
 * same-timestamp ties so tied rows are not dropped at the page edge, carried
 * as `<iso>|<id>` in base64url (an iso date has no pipe, so the first `|`
 * splits date and id). a date-only cursor (or one ending in `|` with no id)
 * filters strictly older rows */
export function date_id_keyset(
  date_col: AnyPgColumn,
  id_col: AnyPgColumn,
  next?: string
): SQL | undefined {
  const raw = decode_date_cursor(next);
  if (!raw) return undefined;
  const pipe = raw.indexOf("|");
  const date = pipe < 0 ? raw : raw.slice(0, pipe);
  const id = pipe < 0 ? "" : raw.slice(pipe + 1);
  if (!id) return sql`${date_col} < ${date}`;
  return sql`(${date_col}, ${id_col}) < (${date}::timestamptz, ${id}::text)`;
}

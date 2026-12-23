import { resp } from "@/helpers/https";
import { problem } from "$/partner/problem";
import { decode_date_cursor } from "$/pg/queries/helpers";

export const PAGE_DEFAULT = 20;
export const PAGE_MAX = 50;

/** the cursor the list's query hands out: a date, or a date then `|<id>`
 * where rows share a date (payouts) */
export type CursorKind = "date" | "date_id";

export interface IPageQuery {
  limit: number;
  /** the query's own cursor, checked well-formed */
  next?: string;
}

const ISO =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

/** a real calendar instant: the query compares it to a timestamp column, so a
 * malformed one would fail there instead of answering 400 */
function is_iso(s: string) {
  const m = ISO.exec(s);
  if (!m) return false;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const day = new Date(Date.UTC(y, mo - 1, d));
  return (
    day.getUTCFullYear() === y &&
    day.getUTCMonth() === mo - 1 &&
    day.getUTCDate() === d
  );
}

function cursor_ok(cursor: string, kind: CursorKind) {
  if (cursor.length > 200 || !/^[A-Za-z0-9_-]+$/.test(cursor)) return false;
  let raw: string | undefined;
  try {
    raw = decode_date_cursor(cursor);
  } catch {
    return false;
  }
  if (!raw) return false;
  const pipe = raw.indexOf("|");
  if (pipe < 0) return is_iso(raw);
  // a date-only cursor still pages a `date_id` list, as the page's does
  return (
    kind === "date_id" && is_iso(raw.slice(0, pipe)) && pipe < raw.length - 1
  );
}

const invalid = (path: "limit" | "cursor", message: string) =>
  problem("invalid_request", { errors: [{ path, message }] });

/** `limit` (1-50, default 20) and the opaque `cursor` a list answer's
 * `next_cursor` handed out */
export function page_query(url: URL, kind: CursorKind): IPageQuery | Response {
  const l = url.searchParams.get("limit");
  let limit = PAGE_DEFAULT;
  if (l !== null) {
    if (!/^\d{1,2}$/.test(l) || +l < 1 || +l > PAGE_MAX) {
      return invalid("limit", `must be a whole number from 1 to ${PAGE_MAX}`);
    }
    limit = +l;
  }
  const cursor = url.searchParams.get("cursor");
  if (cursor === null) return { limit };
  if (!cursor_ok(cursor, kind)) return invalid("cursor", "is not valid");
  return { limit, next: cursor };
}

/** a `/dashboard*` answer: money figures are never cached */
export const no_store = (body: object) =>
  resp.json(body, 200, { "cache-control": "no-store" });

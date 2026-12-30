import { resp } from "@/helpers/https";
import { problem } from "$/partner/problem";
import { decode_date_cursor } from "$/pg/queries/helpers";

export const PAGE_DEFAULT = 20;
export const PAGE_MAX = 50;

export interface IPageQuery {
  limit: number;
  /** the query's own cursor, checked well-formed */
  next?: string;
}

const ISO =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?(Z|[+-](0\d|1[0-5]):[0-5]\d)$/;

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

function has_control_char(s: string) {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function cursor_ok(cursor: string) {
  if (cursor.length > 200 || !/^[A-Za-z0-9_-]+$/.test(cursor)) return false;
  let raw: string | undefined;
  try {
    raw = decode_date_cursor(cursor);
  } catch {
    return false;
  }
  if (!raw) return false;
  const pipe = raw.indexOf("|");
  // date-only cursor filters strictly older rows
  if (pipe < 0) return is_iso(raw);
  const id = raw.slice(pipe + 1);
  return (
    is_iso(raw.slice(0, pipe)) && id.trim().length > 0 && !has_control_char(id)
  );
}

const invalid = (path: "limit" | "cursor", message: string) =>
  problem("invalid_request", { errors: [{ path, message }] });

/** `limit` (1-50, default 20) and the opaque `cursor` from a list answer's
 * `next_cursor` (also accepts base64url date-only `<iso>` cursors) */
export function page_query(url: URL): IPageQuery | Response {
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
  if (!cursor_ok(cursor)) return invalid("cursor", "is not valid");
  return { limit, next: cursor };
}

/** a `/dashboard*` answer: money figures are never cached */
export const no_store = (body: object) =>
  resp.json(body, 200, { "cache-control": "no-store" });

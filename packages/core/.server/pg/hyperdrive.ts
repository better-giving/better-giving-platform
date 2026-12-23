// the Hyperdrive side of the connection: a node-postgres pool for one request,
// on the binding's connection string. db-pool.ts loads this file with a
// dynamic import() only when a request has the binding. `pg` reads `Buffer` as
// it loads, which a browser test that reaches db-pool.ts through a route does
// not have, so nothing that file imports at the top may reach `pg`.
import { drizzle } from "drizzle-orm/node-postgres";
import {
  Pool,
  type QueryArrayConfig,
  type QueryArrayResult,
  type QueryConfig,
  type QueryConfigValues,
  type QueryResult,
  type QueryResultRow,
  type Submittable,
} from "pg";
import { type Db } from "./drizzle";
import * as schema from "./schema";

const RETRY_DELAYS_MS = [50, 150] as const;

const TRANSIENT_MESSAGES = new Map<string, string>([
  ["Network connection lost", "WORKERD_NETWORK_CONNECTION_LOST"],
  ["Network connection lost.", "WORKERD_NETWORK_CONNECTION_LOST"],
  [
    "Connection terminated unexpectedly",
    "PG_CONNECTION_TERMINATED_UNEXPECTEDLY",
  ],
  ["Connection terminated", "PG_CONNECTION_TERMINATED"],
]);

const FORBIDDEN_LOCK_CLAUSE_RE =
  /\bfor\s+(?:no\s+key\s+update|update|key\s+share|share)\b/i;
// a false positive on an `into` identifier only skips retry, so no need to
// parse SELECT ... INTO target lists
const SELECT_INTO_RE = /\binto\b/i;
const VOLATILE_FN_RE =
  /\b(?:nextval|setval|lo_create|lo_unlink)\b|\bpg_(?:try_)?advisory_/i;

function scan_quoted(
  raw: string,
  start: number,
  quote: "'" | '"',
  backslash_escape: boolean
): number | null {
  let i = start + 1;
  const len = raw.length;
  while (i < len) {
    if (backslash_escape && raw[i] === "\\") {
      i += 2;
      continue;
    }
    if (raw[i] === quote) {
      if (raw[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return null;
}

function normalize_sql(raw: string): string | null {
  let out = "";
  let i = 0;
  const len = raw.length;

  while (i < len) {
    const ch = raw[i]!;
    const next = raw[i + 1];

    if (ch === "-" && next === "-") {
      i += 2;
      while (i < len && raw[i] !== "\n" && raw[i] !== "\r") i++;
      out += " ";
      continue;
    }

    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (raw[i] === "/" && raw[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (raw[i] === "*" && raw[i + 1] === "/") {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      if (depth > 0) return null;
      out += " ";
      continue;
    }

    if (ch === "'") {
      const prev = i > 0 ? raw[i - 1]! : "";
      const prev_prev = i > 1 ? raw[i - 2]! : "";
      const is_escape =
        (prev === "e" || prev === "E") &&
        (i === 1 || !/[A-Za-z0-9_$]/.test(prev_prev));
      const end = scan_quoted(raw, i, "'", is_escape);
      if (end === null) return null;
      i = end;
      out += " '' ";
      continue;
    }

    if (ch === '"') {
      const end = scan_quoted(raw, i, '"', false);
      if (end === null) return null;
      // keep double-quoted identifiers so quoted volatile calls like
      // "pg_advisory_lock"(1) remain visible to the function check
      out += raw.slice(i, end);
      i = end;
      continue;
    }

    if (ch === "$") {
      const prev = i > 0 ? raw[i - 1]! : "";
      if (!/[A-Za-z0-9_$]/.test(prev)) {
        const tag_match = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(raw.slice(i));
        if (tag_match) {
          const tag = tag_match[0];
          const close_idx = raw.indexOf(tag, i + tag.length);
          if (close_idx === -1) return null;
          i = close_idx + tag.length;
          out += " '' ";
          continue;
        }
      }
    }

    out += ch;
    i++;
  }

  return out;
}

function is_readonly_select(raw: string): boolean {
  const normalized = normalize_sql(raw);
  if (normalized === null) return false;
  const body = normalized.trim().replace(/;$/, "").trimEnd();
  if (!/^select\s/i.test(body)) return false;
  if (body.includes(";")) return false;
  if (FORBIDDEN_LOCK_CLAUSE_RE.test(body)) return false;
  if (SELECT_INTO_RE.test(body)) return false;
  if (VOLATILE_FN_RE.test(body)) return false;
  return true;
}

function is_submittable(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    "submit" in value &&
    typeof (value as { submit?: unknown }).submit === "function"
  );
}

function extract_sql(query_or_config: unknown): string | null {
  if (typeof query_or_config === "string") return query_or_config;
  if (
    query_or_config !== null &&
    typeof query_or_config === "object" &&
    "text" in query_or_config &&
    typeof (query_or_config as { text?: unknown }).text === "string"
  ) {
    return (query_or_config as { text: string }).text;
  }
  return null;
}

function transient_reason(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const { code, routine, message } = err as {
    code?: unknown;
    routine?: unknown;
    message?: unknown;
  };
  const has_routine = typeof routine === "string" && routine.length > 0;
  if (code === "58000" && !has_routine) return "58000";
  if (
    (code === undefined || code === null || code === "") &&
    typeof message === "string"
  ) {
    return TRANSIENT_MESSAGES.get(message);
  }
  return undefined;
}

export class HyperdrivePool extends Pool {
  private readonly pending_sleeps = new Set<() => void>();

  override end(): Promise<void>;
  override end(callback: () => void): void;
  override end(callback?: () => void): Promise<void> | void {
    const cancels = [...this.pending_sleeps];
    this.pending_sleeps.clear();
    for (const cancel of cancels) cancel();
    return callback ? super.end(callback) : super.end();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const finish = () => {
        this.pending_sleeps.delete(cancel);
        resolve();
      };
      const cancel = () => {
        clearTimeout(timer);
        finish();
      };
      this.pending_sleeps.add(cancel);
      timer = setTimeout(finish, ms);
    });
  }

  override query<T extends Submittable>(queryStream: T): T;
  override query<R extends any[] = any[], I = any[]>(
    queryConfig: QueryArrayConfig<I>,
    values?: QueryConfigValues<I>
  ): Promise<QueryArrayResult<R>>;
  override query<R extends QueryResultRow = any, I = any[]>(
    queryConfig: QueryConfig<I>
  ): Promise<QueryResult<R>>;
  override query<R extends QueryResultRow = any, I = any[]>(
    queryTextOrConfig: string | QueryConfig<I>,
    values?: QueryConfigValues<I>
  ): Promise<QueryResult<R>>;
  override query<R extends any[] = any[], I = any[]>(
    queryConfig: QueryArrayConfig<I>,
    callback: (err: Error, result: QueryArrayResult<R>) => void
  ): void;
  override query<R extends QueryResultRow = any, I = any[]>(
    queryTextOrConfig: string | QueryConfig<I>,
    callback: (err: Error, result: QueryResult<R>) => void
  ): void;
  override query<R extends QueryResultRow = any, I = any[]>(
    queryText: string,
    values: QueryConfigValues<I>,
    callback: (err: Error, result: QueryResult<R>) => void
  ): void;
  override query(...args: unknown[]): unknown {
    const [first, second, third] = args;
    const has_callback =
      typeof first === "function" ||
      typeof second === "function" ||
      typeof third === "function";
    if (has_callback || is_submittable(first)) {
      return (super.query as (...a: unknown[]) => unknown).apply(this, args);
    }
    const sql = extract_sql(first);
    if (sql === null || !is_readonly_select(sql)) {
      return (super.query as (...a: unknown[]) => unknown).apply(this, args);
    }
    return this.query_with_retry(args);
  }

  private async query_with_retry(args: unknown[]): Promise<unknown> {
    const call_super = super.query as (...a: unknown[]) => Promise<unknown>;
    for (let retry_idx = 0; ; retry_idx++) {
      try {
        return await call_super.apply(this, args);
      } catch (err) {
        if (this.ending) throw err;
        const delay = RETRY_DELAYS_MS[retry_idx];
        const reason = delay !== undefined ? transient_reason(err) : undefined;
        if (delay === undefined || reason === undefined) throw err;
        await this.sleep(delay);
        if (this.ending) throw err;
        console.warn("pg pool: retrying read query", {
          attempt: retry_idx + 2,
          reason,
        });
      }
    }
  }
}

export function open_hyperdrive_db(connection_string: string) {
  const pool = new HyperdrivePool({
    connectionString: connection_string,
    // workerd allows 6 open connections per request
    max: 5,
  });
  pool.on("error", (err: Error) => {
    console.warn("pg pool: idle client error", err);
  });
  // both drivers answer the one query and `transaction` API, so callers keep
  // the one `Db` type; only the session class underneath differs, and nothing
  // here reads it
  const db = drizzle(pool, { schema }) as unknown as Db;
  return { db, close: () => pool.end() };
}

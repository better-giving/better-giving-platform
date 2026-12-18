// @sentry/core, not an sdk: this module runs in the browser (react-router's
// sdk) and on workerd (@sentry/cloudflare), and both route captureException
// to whichever client is current
import { captureException } from "@sentry/core";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { HttpError } from "@/helpers/https";
import { redact, redact_text } from "./redact";

// user errors (4xx Responses, thrown data() with 4xx status, a refused
// HttpError) are expected and must not page the team. everything else reaches
// sentry — an unrefused HttpError at any status included.
function is_user_error(err: unknown): boolean {
  if (err instanceof HttpError) return err.refused;
  if (err instanceof Response) return err.status >= 400 && err.status < 500;
  // upstream AI Gateway 4xx (quota, auth, bad gateway id, rate limit) is an
  // operational error, not a visitor's invalid request
  if (
    err &&
    typeof err === "object" &&
    (err as { name?: unknown }).name === "AiGatewayError"
  ) {
    return false;
  }
  if (err && typeof err === "object" && "status" in err) {
    const s = (err as { status: unknown }).status;
    return typeof s === "number" && s >= 400 && s < 500;
  }
  return false;
}

/**
 * a rejection reason is whatever the rejecting code passed, and a plain object
 * that references itself throws here rather than serialising. the client sink
 * is the only capture path — sentry's own capturing integrations are removed
 * in `integrations.ts` — so a throw inside it loses the event outright.
 */
function describe(err: object): string {
  try {
    return JSON.stringify(err) ?? "";
  } catch {
    return Object.prototype.toString.call(err);
  }
}

// a thrown redirect has no url — react-router builds it — so its Location is
// what names it. either keeps only its path: the query can carry input.
function response_error(res: Response): Error {
  const target = res.headers.get("Location") ?? res.url;
  const where = target ? path_of(target) : "";
  return new Error(`Response ${res.status}${where ? ` ${where}` : ""}`);
}

// try, not URL.parse: this runs in donors' browsers, and safari has it from 18.
// an unparseable target leaves the status alone — a throw here loses the report
function path_of(target: string): string {
  try {
    return new URL(target, "https://x").pathname;
  } catch {
    return "";
  }
}

// wrap non-Error throws so sentry gets a stack from the report site.
// handles cross-realm Error objects (instanceof fails across iframes/workers).
function normalize(err: unknown): unknown {
  if (err instanceof Error) return err;
  if (err instanceof Response) return response_error(err);
  if (typeof err === "string") return new Error(err);
  if (err && typeof err === "object") {
    const msg =
      "message" in err &&
      typeof (err as { message: unknown }).message === "string"
        ? (err as { message: string }).message
        : describe(err);
    const wrapped = new Error(msg || "(no message)");
    if (
      "stack" in err &&
      typeof (err as { stack: unknown }).stack === "string"
    ) {
      wrapped.stack = (err as { stack: string }).stack;
    }
    return wrapped;
  }
  return new Error(err === undefined ? "(undefined error)" : String(err));
}

/**
 * safari refuses `ApplePaySession` when a third party embeds `/forms/:id` over
 * plain http, and stripe's availability probe throws it inside a promise nobody
 * owns — so it lands in the unhandled-rejection sink. nothing of ours is broken:
 * apple pay simply doesn't render and every other method works, and http
 * embedders are not a supported configuration. webkit refuses the same way, in
 * other words, when the https embedder is a different origin from the form.
 *
 * both halves are required. the name alone is a generic dom error and keying on
 * it would bury real defects. read as plain properties rather than
 * `instanceof DOMException` because the rejection crosses the embedder's realm,
 * where instanceof fails — the same reasoning `normalize` already carries.
 */
function is_apple_pay_embed_refusal(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const { name, message } = err as { name?: unknown; message?: unknown };
  return (
    name === "InvalidAccessError" &&
    typeof message === "string" &&
    /apple pay session from a document with an? (insecure parent frame|different security origin than its top-level frame)/i.test(
      message
    )
  );
}

// pg/neon error fields that name schema, never row values. `detail` and
// `message` are left behind: `Key (email)=(…) already exists` echoes the row.
const PG_FIELDS = ["code", "constraint", "table", "column", "routine"] as const;

// safe identifier for sqlstate (`23505`, `57014`), node errno (`ETIMEDOUT`),
// or a static driver code below: never free-form text or row values
const SAFE_CODE = /^[A-Z0-9_]{2,64}$/;
// safe postgres catalog identifier or C routine name (`donations`, `don_email`)
const SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_.$]{0,127}$/;

// known static messages thrown by `pg`, `pg-pool`, and `workerd` with no `.code`
// property. exact allowlist only: an arbitrary postgres message can echo input.
const DRIVER_CODES: Readonly<Record<string, string>> = {
  "Connection terminated unexpectedly": "PG_CONNECTION_TERMINATED_UNEXPECTEDLY",
  "Connection terminated due to connection timeout": "PG_CONNECTION_TIMEOUT",
  "Connection terminated": "PG_CONNECTION_TERMINATED",
  "timeout exceeded when trying to connect": "PG_CONNECT_TIMEOUT",
  "timeout expired": "PG_TIMEOUT_EXPIRED",
  "Query read timeout": "PG_QUERY_READ_TIMEOUT",
  "Cannot use a pool after calling end on the pool": "PG_POOL_ENDED",
  "Client has encountered a connection error and is not queryable":
    "PG_CLIENT_CONNECTION_ERROR",
  "Client was closed and is not queryable": "PG_CLIENT_CLOSED",
  "Network connection lost": "WORKERD_NETWORK_CONNECTION_LOST",
  "Network connection lost.": "WORKERD_NETWORK_CONNECTION_LOST",
};

const DRIVER_NAMES: Readonly<Record<string, string>> = {
  AbortError: "ABORT_ERR",
  TimeoutError: "TIMEOUT_ERR",
};

function safe_code(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_CODE.test(value) ? value : undefined;
}

function safe_ident(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_IDENT.test(value)
    ? value
    : undefined;
}

// NeonDbError attaches transport failures on `sourceError`, not `cause`;
// keep walking past a message/name fallback so a deeper explicit `.code` wins
function driver_code_of(root: unknown): string | undefined {
  const seen = new Set<unknown>();
  let fallback: string | undefined;
  let cur: unknown = root;
  for (let i = 0; i < MAX_CAUSES && cur && typeof cur === "object"; i++) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const obj = cur as Record<string, unknown>;
    const explicit = safe_code(obj.code);
    if (explicit) return explicit;
    if (!fallback) {
      if (
        typeof obj.message === "string" &&
        Object.hasOwn(DRIVER_CODES, obj.message)
      ) {
        fallback = DRIVER_CODES[obj.message];
      } else if (
        typeof obj.name === "string" &&
        Object.hasOwn(DRIVER_NAMES, obj.name)
      ) {
        fallback = DRIVER_NAMES[obj.name];
      }
    }
    cur = obj.cause ?? obj.sourceError;
  }
  return fallback;
}

/**
 * a failed drizzle query's message ends in `params: …` — every bound value, a
 * donor's email, name and address included — and its stack header repeats it.
 * swapped for the query text plus the pg error's schema-only fields and a
 * sanitized driver error code before anything reaches the console or sentry.
 */
function scrub_query_error(err: DrizzleQueryError): Error {
  const scrubbed = new Error(`Failed query: ${err.query}`);
  const header = `${err.name}: ${err.message}`;
  if (err.stack?.startsWith(header)) {
    scrubbed.stack = `Error: ${scrubbed.message}${err.stack.slice(header.length)}`;
  }
  const pg: unknown = err.cause;
  if (pg && typeof pg === "object") {
    for (const f of PG_FIELDS) {
      if (f === "code") continue;
      const val = safe_ident((pg as Record<string, unknown>)[f]);
      if (val) Object.assign(scrubbed, { [f]: val });
    }
  }
  const code = driver_code_of(pg);
  if (code) Object.assign(scrubbed, { code });
  return scrubbed;
}

// callers wrap: `new Error("…", { cause })`. the chain is copied down to the
// query error rather than mutated — the caller may still rethrow its error.
function scrub(error: unknown, seen = new Set<unknown>()): unknown {
  if (error instanceof DrizzleQueryError) return scrub_query_error(error);
  if (!(error instanceof Error) || seen.has(error)) return error;
  seen.add(error);
  const cause = scrub(error.cause, seen);
  if (cause === error.cause) return error;
  const copy: Error = Object.create(
    Object.getPrototypeOf(error),
    Object.getOwnPropertyDescriptors(error)
  );
  copy.cause = cause;
  // the copied stack accessor reads the original's internals and comes back
  // undefined on v8, so the copy carries the string itself
  Object.defineProperty(copy, "stack", {
    value: error.stack,
    writable: true,
    configurable: true,
  });
  return copy;
}

const MAX_CAUSES = 5;

// `cause` is whatever the wrapping code passed, and a chain can loop back
function cause_chain(err: Error): Error[] {
  const seen = new Set<unknown>([err]);
  const chain: Error[] = [];
  let next = err.cause;
  while (next !== undefined && !seen.has(next) && chain.length < MAX_CAUSES) {
    seen.add(next);
    const link = normalize(next) as Error;
    chain.push(link);
    next = link.cause;
  }
  return chain;
}

function pg_fields(err: object | undefined): Record<string, unknown> {
  const pg: Record<string, unknown> = {};
  if (!err) return pg;
  for (const f of PG_FIELDS) {
    if (!(f in err)) continue;
    const v = (err as Record<string, unknown>)[f];
    const safe = f === "code" ? safe_code(v) : safe_ident(v);
    if (safe) pg[f] = safe;
  }
  return pg;
}

function first_pg_fields(e: Error, chain: Error[]): Record<string, unknown> {
  for (const link of [e, ...chain]) {
    const pg = pg_fields(link);
    if (Object.keys(pg).length > 0) return pg;
  }
  const code = driver_code_of(e);
  return code ? { code } : {};
}

// context keys Workers Logs should index at the top level of the entry
const INDEXED = [
  "donation_id",
  "don_id",
  "npo_id",
  "endow_id",
  "dist_id",
  "order_id",
  "provider",
  "model",
  "where",
] as const;

// a context may hold anything a caller had to hand, a cycle included, and the
// log line must still be one json-serialisable object. a cycle is a reference
// back to an ancestor of the current value — a value merely reached twice
// (the same amount under two keys) is logged in full both times.
function json_safe(value: unknown): unknown {
  try {
    const ancestors: unknown[] = [];
    const text = JSON.stringify(value, function (this: unknown, _, v) {
      if (typeof v === "bigint") return v.toString();
      if (!v || typeof v !== "object") return v;
      // the replacer walks depth-first and `this` is the value's holder, so
      // everything above the holder on the stack is a finished sibling branch
      while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop();
      if (ancestors.includes(v)) return "[circular]";
      // JSON.stringify writes an Error as `{}`
      const out =
        v instanceof Error
          ? { name: v.name, message: v.message, stack: v.stack }
          : v;
      ancestors.push(out);
      return out;
    });
    return JSON.parse(text ?? "null");
  } catch {
    return describe(Object(value));
  }
}

// redact copies plain objects and errors only, so a URL or class instance
// keeps its token until it is serialised — redaction runs on the result
function safe_redacted(value: unknown): unknown {
  return redact(json_safe(value));
}

// `normalize` describes a non-Error from its own fields, after redact ran
function redacted_fields(err: Error) {
  return {
    name: err.name,
    message: redact_text(err.message),
    stack: err.stack && redact_text(err.stack),
  };
}

/**
 * the one object a report logs, for Cloudflare Workers Logs to index by field.
 * built from the scrubbed error and the serialised, redacted context, with the
 * error's message and stack redacted again once `normalize` has built them.
 */
function log_entry(
  error: unknown,
  { level, tag }: Severity,
  context: Record<string, unknown> | undefined
): Record<string, unknown> {
  const e = normalize(error) as Error;
  const chain = cause_chain(e);
  const pg = first_pg_fields(e, chain);
  const causes = chain.map(redacted_fields);
  const indexed: Record<string, unknown> = {};
  for (const k of INDEXED) {
    const v = context?.[k];
    if (typeof v === "string" || typeof v === "number") indexed[k] = v;
  }
  return {
    event: "report",
    level,
    tag,
    error: {
      ...redacted_fields(e),
      ...pg,
      ...(causes.length ? { causes } : {}),
    },
    ...indexed,
    ...(context ? { context } : {}),
  };
}

type Severity =
  | { level: "error"; tag: "bug" }
  | { level: "warning"; tag: "degraded" }
  | { level: "info"; tag: "user" };

// a user error never reaches sentry, and its log line must not read as a bug
function severity_of(error: unknown, level: "error" | "warning"): Severity {
  if (is_user_error(error)) return { level: "info", tag: "user" };
  return level === "error" ? { level, tag: "bug" } : { level, tag: "degraded" };
}

function write(level: Severity["level"], ...args: unknown[]): void {
  if (level === "error") console.error(...args);
  else if (level === "warning") console.warn(...args);
  else console.info(...args);
}

function capture(
  raw: unknown,
  level: "error" | "warning",
  raw_context?: Record<string, unknown>
): void {
  const error = redact(scrub(raw));
  const context =
    raw_context &&
    (safe_redacted(raw_context) as Record<string, unknown> | undefined);
  const severity = severity_of(error, level);
  // devtools expands a live error and its causes; the flat entry is for
  // Workers Logs, which only the server writes to
  if (typeof window === "undefined") {
    write(severity.level, log_entry(error, severity, context));
  } else write(severity.level, error, context);
  if (severity.tag === "user") return;
  const pg =
    error instanceof Error ? first_pg_fields(error, cause_chain(error)) : {};
  const has_pg = Object.keys(pg).length > 0;
  // preserve the original non-Error value as extra context so opaque objects aren't lost.
  const base_extra =
    error instanceof Error || error instanceof Response
      ? context
      : { ...context, original_error: safe_redacted(error) };
  const extra = has_pg ? { ...base_extra, pg } : base_extra;
  // bugsink stores and displays level but deliberately does not index it as a
  // searchable tag, so the error/degraded split is carried by a tag of our own.
  captureException(redact(normalize(error)), {
    level,
    tags: {
      report: severity.tag,
      ...(typeof pg.code === "string" ? { pg_code: pg.code } : {}),
    },
    ...(extra ? { extra } : {}),
  });
}

export function report_error(
  error: unknown,
  context?: Record<string, unknown>
): void {
  capture(error, "error", context);
}

/**
 * a third party we don't control was unreachable from the visitor's browser —
 * a blocked script, a dropped fetch, an sdk that never came up — or from our
 * server, a provider's host down. nothing in this repo is broken when one
 * fires, and they outnumber real defects by orders of magnitude, so they're
 * kept at warning level and tagged `report:degraded`: `report:bug` stays a
 * queryable list of our own bugs, while a provider outage is still visible as
 * a rate change.
 *
 * only for failures already handled — the caller must have degraded the ui, or
 * answered so the provider retries.
 */
export function report_degraded(
  error: unknown,
  context?: Record<string, unknown>
): void {
  capture(error, "warning", context);
}

/**
 * the `unhandledrejection` sink: a rejection nobody owns, classified before it
 * is levelled. everything unrecognised is still an error — this is a list of
 * known third-party noise, not a filter over our own bugs.
 */
export function report_unhandled(reason: unknown): void {
  if (is_apple_pay_embed_refusal(reason)) {
    report_degraded(reason);
    return;
  }
  report_error(reason);
}

// .catch-friendly variants that report + return a value.

export function report_null(error: unknown): null {
  report_error(error);
  return null;
}

export function report_degraded_null(error: unknown): null {
  report_degraded(error);
  return null;
}

export function report_undefined(error: unknown): undefined {
  report_error(error);
  return undefined;
}

export function report_msg(error: unknown, msg: string): string {
  report_error(error);
  return msg;
}

export function report_obj<T>(error: unknown, value: T): T {
  report_error(error);
  return value;
}

function extract_msg(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const m = (error as { message: unknown }).message;
    if (typeof m === "string") return m;
  }
  return "Server Error";
}

export function report_resp(
  error: unknown,
  message?: string,
  status = 500
): Response {
  report_error(error);
  return new Response(message ?? extract_msg(error), { status });
}

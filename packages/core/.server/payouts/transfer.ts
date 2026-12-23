import { createHash, randomUUID } from "node:crypto";

export { payout_cents, payout_total } from "./amount";

export type NotFundedStep = "recipient" | "quote" | "transfer" | "fund";

/** a Wise payout failed with no money moved */
export class NotFundedError extends Error {
  readonly step?: NotFundedStep;
  constructor(cause: unknown, step?: NotFundedStep) {
    super("transfer not funded", { cause });
    this.name = "NotFundedError";
    this.step = step;
  }
}

const MAX_REASON_LEN = 500;

function safe_json(value: unknown): string | null {
  try {
    const out = JSON.stringify(value);
    if (!out || out === "{}" || out === "[]") return null;
    return out;
  } catch {
    return null;
  }
}

function format_error_entry(entry: unknown, depth = 0): string | null {
  if (!entry || typeof entry !== "object" || depth > 3) return null;
  const e = entry as Record<string, unknown>;
  if (e.error && typeof e.error === "object") {
    const nested = format_error_entry(e.error, depth + 1);
    if (nested) return nested;
  }
  const code =
    typeof e.code === "string" && e.code.trim()
      ? e.code.trim()
      : typeof e.error === "string" && e.error.trim()
        ? e.error.trim()
        : "";
  const msg =
    typeof e.message === "string" && e.message.trim()
      ? e.message.trim()
      : typeof e.error_description === "string" && e.error_description.trim()
        ? e.error_description.trim()
        : "";
  if (code && msg) return `${code}: ${msg}`;
  if (code) return code;
  if (msg) return msg;
  return null;
}

function extract_reason(value: unknown, depth = 0): string {
  if (depth > 3 || value == null) return "";
  if (value instanceof Error) {
    return value.message.trim() || value.name.trim();
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return extract_reason(JSON.parse(trimmed), depth + 1);
      } catch {
        // fall through to raw text
      }
    }
    return trimmed;
  }
  if (Array.isArray(value)) {
    const parts = value
      .map(
        (item) =>
          format_error_entry(item) ??
          (typeof item === "string" ? item.trim() : null)
      )
      .filter((x): x is string => Boolean(x));
    if (parts.length > 0) return parts.join("; ");
    return safe_json(value) ?? "";
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.errors)) {
      const from_errors = extract_reason(obj.errors, depth + 1);
      if (from_errors) return from_errors;
    }
    const single = format_error_entry(obj);
    if (single) return single;
    if (Array.isArray(obj.errors) && obj.errors.length === 0) {
      const { errors: _, ...rest } = obj;
      return safe_json(rest) ?? "";
    }
    return safe_json(obj) ?? "";
  }
  return String(value);
}

/** turns a `NotFundedError` cause (Wise JSON body, error array, or Error) into
 * a short, readable ops alert reason without `[object Object]` or throwing;
 * oversized responses are truncated to `MAX_REASON_LEN` */
export function not_funded_reason(
  cause: unknown,
  step?: NotFundedStep
): string {
  let raw = "";
  try {
    raw = extract_reason(cause).replace(/\s+/g, " ").trim();
  } catch {
    raw = "";
  }
  const text = raw || "unknown error";
  const prefixed = step ? `${step}: ${text}` : text;
  if (prefixed.length <= MAX_REASON_LEN) return prefixed;
  return `${prefixed.slice(0, MAX_REASON_LEN - 3)}...`;
}

// fixed namespace for the uuid v5 below; changing it re-keys every ref
const REF_NAMESPACE = Buffer.from("cb853edef275466b85c79409fa3f037a", "hex");

/**
 * a claim's wise `customerTransactionId` (its idempotency key): uuid v5 of
 * recipient + total + claimed id set + a nonce drawn per claim. made once, in
 * the claim's tx, and stored on the claimed rows, so a retry within the claim
 * reuses it; a set released and claimed again gets a new one, never the
 * earlier claim's transfer, which wise may have cancelled meanwhile.
 */
export function transfer_ref(
  ref_key: string,
  total: number,
  ids: string[],
  nonce: string = randomUUID()
): string {
  return uuid_v5(
    JSON.stringify([ref_key, total.toFixed(2), [...ids].sort(), nonce])
  );
}

/**
 * a run that sends no transfer, its rows all recovered as owed: uuid v5 of
 * the party (an npo id, or a referrer id) + the claimed id set, with no nonce.
 * the claim settles the set in the same tx, so a retry finds nothing pending
 * and the ref never recurs
 */
export function recovered_run_ref(
  party: number | string,
  ids: string[]
): string {
  return uuid_v5(JSON.stringify(["recovered", party, [...ids].sort()]));
}

/**
 * a manual wire's settlement id: uuid v5 of the provider and its own
 * reference. the same reference at two providers never collides; recording
 * one wire twice does
 */
export function wire_settlement_id(
  provider: string,
  provider_tx_id: string
): string {
  return uuid_v5(JSON.stringify(["manual_wire", provider, provider_tx_id]));
}

function uuid_v5(name: string): string {
  const b = createHash("sha1")
    .update(REF_NAMESPACE)
    .update(name)
    .digest()
    .subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

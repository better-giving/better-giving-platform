// photo upload (`/photo-upload?token=<token>`), bank request confirm
// (`/bank-confirm?token=<token>`) and password reset
// (`/login/reset?...&token=<token>`) urls carry live credentials, so no log
// line or error report of ours may carry them. legacy path forms
// (`/photo-upload/<token>`, `https://<site>/photo/<token>`,
// `/api/auth/reset-password/<token>`) stay redacted too so old breadcrumbs,
// in-flight links and hosted-site errors cannot leak them. a donor's private
// gift page on a hosted site (`https://<site>/gift/<token>`) is redacted too,
// since its token alone opens the gift. only a full url matches `/photo/` and
// `/gift/`, so a source path stays readable.
const PATH_TOKEN =
  /(\/photo-upload\/(?!_\.data(?=[?#\s"'<>\\]|$))|\/api\/auth\/reset-password\/|https?:\/\/[^/\s"'<>]+\/(?:photo|gift)\/)[^/?#\s"'<>\\]+/gi;

const TOKEN_QUERY_URL =
  /(\/(?:photo-upload|bank-confirm|login\/reset)(?:\/(?:_\.data)?|\.data)?\?)([^#\s"'<>\\]+)/gi;

const is_token_param = (name: string): boolean => {
  try {
    return (
      decodeURIComponent(name.replace(/\+/g, " ")).toLowerCase() === "token"
    );
  } catch {
    return name.toLowerCase() === "token";
  }
};

const redact_token_query = (query: string): string =>
  query
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      if (eq === -1) return pair;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      return value && is_token_param(name) ? `${name}=[redacted]` : pair;
    })
    .join("&");

export const redact_text = (text: string): string =>
  text
    .replace(
      TOKEN_QUERY_URL,
      (_, prefix: string, query: string) =>
        `${prefix}${redact_token_query(query)}`
    )
    .replace(PATH_TOKEN, "$1[redacted]");

/** `value` with every string in it redacted. Plain objects, arrays and errors
 * that held a token are copied, never mutated, and anything that held none is
 * returned as it is; any other object, and a cycle, passes untouched. */
export function redact<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === "string") return redact_text(value) as T;
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    const items = value.map((item) => redact(item, seen));
    return items.some((item, i) => item !== value[i]) ? (items as T) : value;
  }
  if (value instanceof Error) {
    const message = redact_text(value.message);
    const stack = value.stack && redact_text(value.stack);
    const cause = redact(value.cause, seen);
    if (
      message === value.message &&
      stack === value.stack &&
      cause === value.cause
    ) {
      return value;
    }
    const copy: Error = Object.create(
      Object.getPrototypeOf(value),
      Object.getOwnPropertyDescriptors(value)
    );
    copy.message = message;
    // v8's stack is an accessor bound to the original: assigning through the
    // copy reads back undefined, so the copy gets a value of its own
    Object.defineProperty(copy, "stack", {
      value: stack,
      writable: true,
      configurable: true,
    });
    if (cause !== undefined) copy.cause = cause;
    return copy as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = redact(v, seen);
    if (out[k] !== v) changed = true;
  }
  return changed ? (out as T) : value;
}

export const PROBLEM_CODES = [
  "key_invalid",
  "member_forbidden",
  "invalid_request",
  "unprocessable",
  "not_found",
  "idempotency_conflict",
  "fee_not_ready",
  "authorization_expired",
  "cursor_expired",
  "retention_expired",
  "delivery_in_flight",
  "rotation_in_flight",
  "unsupported",
  "endpoint_limit",
  "coin_not_accepted",
  "below_minimum",
  "above_maximum",
  "rate_limited",
  "provider_error",
] as const;

export type ProblemCode = (typeof PROBLEM_CODES)[number];

/** the codes whose answer needs a value of its own go through their own
 * constructor below, so a caller can't send one without it */
type PlainCode = Exclude<
  ProblemCode,
  "below_minimum" | "rate_limited" | "provider_error"
>;

export type FieldError = { path: string; message: string };

const STATUS: Record<PlainCode, number> = {
  key_invalid: 401,
  member_forbidden: 403,
  invalid_request: 400,
  unprocessable: 422,
  not_found: 404,
  idempotency_conflict: 409,
  fee_not_ready: 409,
  authorization_expired: 410,
  cursor_expired: 410,
  retention_expired: 410,
  delivery_in_flight: 409,
  rotation_in_flight: 409,
  endpoint_limit: 422,
  unsupported: 422,
  coin_not_accepted: 422,
  above_maximum: 422,
};

/** `error.message` when a problem carries no `detail` */
const DEFAULT_MESSAGE: Record<ProblemCode, string> = {
  key_invalid: "The API key is missing, malformed or revoked.",
  member_forbidden:
    "The person named in `Better-Giving-Member` is not on this nonprofit's member list with money access.",
  invalid_request: "The request is invalid. Fix the listed fields and retry.",
  unprocessable: "The body is well formed but a value in it is not valid.",
  not_found: "The requested resource was not found.",
  idempotency_conflict:
    "This Idempotency-Key was already used with a different request.",
  fee_not_ready: "The fee for this payment is not ready yet. Retry shortly.",
  authorization_expired:
    "This authorization has expired. Start a new one and retry.",
  cursor_expired:
    "Events before this cursor are no longer kept. Read readiness and the payments you track, then pull from the start.",
  retention_expired:
    "This event is older than the 90 days events are kept, so it can't be sent again.",
  delivery_in_flight:
    "An attempt to send this event is in flight. Wait for it to finish, then resend.",
  rotation_in_flight:
    "An earlier rotation is still in its overlap. Deploy the new secret, then rotate again once previous_secret_until has passed.",
  endpoint_limit:
    "This nonprofit is at its webhook endpoint limit. Remove one first.",
  unsupported: "This request is not supported for this nonprofit.",
  coin_not_accepted: "This coin is not accepted.",
  below_minimum: "The amount is below the minimum.",
  above_maximum: "The amount is above the maximum.",
  rate_limited: "Too many requests. Wait for retry-after seconds, then retry.",
  provider_error:
    "Better Giving or its payment provider hit an error. Retry later.",
};

interface Extra {
  detail?: string;
  errors?: FieldError[];
  /** numbers or text the code's answer carries beside the message, as
   * `minimum_minor` rides `below_minimum` */
  fields?: Record<string, number | string>;
}

/** the keys a problem's own parts own: `fields` may add beside them, never
 * replace one */
const RESERVED = [
  "code",
  "status",
  "error",
  "detail",
  "errors",
  "minimum_minor",
  "type",
  "title",
  "instance",
];

const safe_fields = (fields: Extra["fields"]) =>
  Object.fromEntries(
    Object.entries(fields ?? {}).filter(([k]) => !RESERVED.includes(k))
  );

/**
 * RFC 9457 body reduced to the fields an integrator switches on, in the
 * connector's shape (`.server/connector/problem.ts`): `code` and `status`,
 * with `error: {code, message}` beside them so one parser reads both surfaces.
 * `detail` and `errors` are omitted when absent.
 */
function build(
  status: number,
  code: ProblemCode,
  extra: Extra & { minimum_minor?: number } = {},
  headers?: Record<string, string>
): Response {
  const body: Record<string, unknown> = {
    ...safe_fields(extra.fields),
    code,
    status,
    error: { code, message: extra.detail || DEFAULT_MESSAGE[code] },
  };
  if (extra.detail) body.detail = extra.detail;
  if (extra.errors && extra.errors.length > 0) body.errors = extra.errors;
  if (extra.minimum_minor !== undefined) {
    body.minimum_minor = extra.minimum_minor;
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/problem+json",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

/** RFC 9110 §11.6.1: a 401 carries the challenge for the scheme it wants */
const HEADERS: Partial<Record<PlainCode, Record<string, string>>> = {
  key_invalid: { "www-authenticate": "Bearer" },
};

export function problem(code: PlainCode, extra?: Extra): Response {
  return build(STATUS[code], code, extra, HEADERS[code]);
}

/** `minimum_minor` is absent when the processor refused the amount and named
 * no minimum of its own: the caller is told the processor's refusal, never a
 * minimum that was not the one applied */
export function below_minimum(
  minimum_minor: number | undefined,
  detail?: string
) {
  return build(422, "below_minimum", { detail, minimum_minor });
}

/** a replay that arrives while the first request with its key is still
 * running: the same 409 code, with `retry-after` naming when to send the
 * same request again */
export function idempotency_in_progress(retry_after_s: number): Response {
  return build(
    409,
    "idempotency_conflict",
    {
      detail:
        "A request with this Idempotency-Key is still running. Retry the same request, with the same Idempotency-Key and the same body, after a few seconds.",
    },
    { "retry-after": String(retry_after_s) }
  );
}

/** an upload refused for its size (413) or its type (415). the code stays
 * `invalid_request`, so the code set is unchanged; the status says which */
export function upload_refused(status: 413 | 415, detail: string): Response {
  return build(status, "invalid_request", { detail });
}

export function rate_limited(retry_after_s: number): Response {
  return build(
    429,
    "rate_limited",
    {},
    {
      "retry-after": String(retry_after_s),
    }
  );
}

export function provider_error(
  status: 500 | 502 | 503 | 504,
  detail?: string,
  retry_after_s?: number
): Response {
  return build(
    status,
    "provider_error",
    { detail },
    retry_after_s === undefined
      ? undefined
      : { "retry-after": String(retry_after_s) }
  );
}

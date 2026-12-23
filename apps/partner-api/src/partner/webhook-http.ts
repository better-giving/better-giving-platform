import * as v from "valibot";
import { EVENT_TYPES } from "$/partner/event-types";
import { problem } from "$/partner/problem";
import { MAX_ENDPOINTS } from "$/partner/webhook-endpoints";

export const NO_STORE = { "cache-control": "no-store" };

const Types = v.pipe(
  v.array(v.picklist(EVENT_TYPES)),
  v.minLength(1, "Name at least one event type."),
  v.maxLength(EVENT_TYPES.length),
  v.check(
    (a) => new Set(a).size === a.length,
    "Each event type may be named once."
  )
);

const Url = v.pipe(v.string(), v.maxLength(2048));

export const CreateBody = v.strictObject({
  url: Url,
  types: v.optional(Types),
});

export const PatchBody = v.pipe(
  v.strictObject({
    url: v.optional(Url),
    types: v.optional(Types),
    /** `true` pauses an enabled endpoint, `false` resumes a paused one; on its
     * own, so a refusal never leaves another change behind */
    paused: v.optional(v.boolean()),
  }),
  v.check(
    (b) => Object.keys(b).length > 0,
    "Send at least one of url, types or paused."
  ),
  v.check(
    (b) =>
      b.paused === undefined || (b.url === undefined && b.types === undefined),
    "Pause or resume on its own."
  )
);

const NOT_JSON = Symbol("not json");

/** the body as the schema reads it, or the 400 to answer */
export async function read_body<S extends v.GenericSchema>(
  request: Request,
  schema: S
): Promise<
  { ok: true; body: v.InferOutput<S> } | { ok: false; res: Response }
> {
  const raw: unknown = await request.json().catch(() => NOT_JSON);
  if (raw === NOT_JSON) {
    return {
      ok: false,
      res: problem("invalid_request", { detail: "The body is not JSON." }),
    };
  }
  const parsed = v.safeParse(schema, raw);
  if (parsed.success) return { ok: true, body: parsed.output };
  return {
    ok: false,
    res: problem("invalid_request", {
      errors: parsed.issues.map((i) => ({
        path: v.getDotPath(i) ?? "",
        message: i.message,
      })),
    }),
  };
}

type Failure =
  | { code: "not_found" }
  | { code: "invalid_state"; message: string }
  | { code: "invalid_url"; message: string }
  | { code: "endpoint_limit"; count: number }
  | { code: "retention_expired" }
  | { code: "delivery_in_flight" }
  | { code: "rotation_in_flight"; until: string }
  | { code: "not_subscribed" }
  | { code: "bad_cursor" };

/** the problem a server function's refusal is answered as */
export function failure(r: Failure): Response {
  switch (r.code) {
    case "not_found":
      return problem("not_found");
    case "invalid_state":
      return problem("invalid_request", { detail: r.message });
    case "invalid_url":
      return problem("invalid_request", {
        errors: [{ path: "url", message: r.message }],
      });
    case "endpoint_limit":
      return problem("endpoint_limit", {
        detail: `This nonprofit has ${r.count} webhook endpoints, the most allowed (${MAX_ENDPOINTS}). Remove one first.`,
        fields: { count: r.count, limit: MAX_ENDPOINTS },
      });
    case "retention_expired":
      return problem("retention_expired");
    case "delivery_in_flight":
      return problem("delivery_in_flight");
    case "rotation_in_flight":
      return problem("rotation_in_flight", {
        detail: `An earlier rotation is still in its overlap, until ${r.until}. Deploy the new secret, then rotate again after that time.`,
        fields: { previous_secret_until: r.until },
      });
    case "not_subscribed":
      return problem("invalid_request", {
        errors: [
          {
            path: "event_id",
            message: "This endpoint does not take that event's type.",
          },
        ],
      });
    case "bad_cursor":
      return problem("invalid_request", {
        errors: [
          { path: "cursor", message: "The cursor is not one this list gave." },
        ],
      });
  }
}

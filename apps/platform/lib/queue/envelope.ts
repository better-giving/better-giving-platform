import { KINDS, type Kind } from "./registry";

/** the per-npo split `don_dist` sends. it has no registry kind: it is not a
 * notice but the settlement itself, on a route of its own (`api.q-don-dist`) */
export const NPO_DIST = "npo-don-dist";

export const CRON_TICK = "cron-tick";
export type EnvelopeKind = Kind | typeof NPO_DIST | typeof CRON_TICK;

/** the body of a cloudflare queue message: what qstash carried in the url
 * (`/api/q-handler/<kind>`) and the body, in one json value */
export interface IEnvelope {
  kind: EnvelopeKind;
  payload: unknown;
  /** epoch ms before which the message must not run. set only on a send whose
   * delay is past what queues allows in one hop; the consumer sends it on again
   * for the time that is left */
  not_before?: number;
}

/** cloudflare queues' message limit is 128 KB, about 100 bytes of it metadata */
export const MAX_BODY_BYTES = 120_000;

const KIND_SET = new Set<string>([...KINDS, NPO_DIST, CRON_TICK]);

/** the envelope in `body`, or null when it is not one this app sent */
export function parse_envelope(body: unknown): IEnvelope | null {
  if (typeof body !== "object" || body === null) return null;
  const { kind, payload, not_before } = body as Record<string, unknown>;
  if (typeof kind !== "string" || !KIND_SET.has(kind)) return null;
  if (not_before !== undefined && typeof not_before !== "number") return null;
  return { kind: kind as EnvelopeKind, payload, not_before };
}

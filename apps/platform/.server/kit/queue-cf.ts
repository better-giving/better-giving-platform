// the producer behind `enqueue`, `enqueue_daily`, `schedule` and `don_dist`: each
// message goes on the worker's QUEUE binding and is run by the consumer in
// workers/queue.ts.
import {
  type EnvelopeKind,
  type IEnvelope,
  MAX_BODY_BYTES,
} from "@/queue/envelope";
import { MAX_DELAY_S } from "@/queue/registry";
import type { IMsg } from "@/queue/types";
import { worker_bindings } from "../cloudflare";
import {
  START_WINDOW_MS,
  queue_send_once,
  queue_dedupe_sweep,
} from "../pg/queries/queue-dedupe";

/** the slice of workerd's `Queue` this file calls */
export interface IQueueBinding {
  send(
    body: unknown,
    options?: { contentType?: "json"; delaySeconds?: number }
  ): Promise<unknown>;
}

/** a producer binding, looked up on use: a script outside workerd can import
 * this module, and only a send there fails, saying why */
export const queue_binding = (name: "QUEUE" | "QUEUE_DLQ"): IQueueBinding => {
  const bound = (worker_bindings() as Record<string, unknown> | undefined)?.[
    name
  ];
  if (!bound) throw new Error(`${name} is only bound inside the worker`);
  return bound as IQueueBinding;
};

/** one send in this many pays for a sweep, so the table stays small without a
 * cron of its own */
const SWEEP_ONE_IN = 50;

/** puts one message on the queue, `delay_s` from now. past what queues holds in
 * one hop (24 hours) the message goes with the longest hop and the time it is
 * due, and the consumer sends it on for what is left. */
export async function send_envelope(
  kind: EnvelopeKind,
  payload: unknown,
  delay_s = 0,
  now = Date.now()
): Promise<void> {
  const hop = Math.min(delay_s, MAX_DELAY_S);
  const body: IEnvelope = {
    kind,
    payload,
    ...(delay_s > MAX_DELAY_S && { not_before: now + delay_s * 1000 }),
  };
  const size = new TextEncoder().encode(JSON.stringify(body)).byteLength;
  if (size > MAX_BODY_BYTES) {
    throw new Error(`queue message ${kind} is ${size} bytes, over the limit`);
  }
  await queue_binding("QUEUE").send(body, {
    contentType: "json",
    ...(hop > 0 && { delaySeconds: hop }),
  });
}

/** the row a dedupe key is kept under: its sha-256, since some keys hold an
 * email address (`invite-email`'s invitee) and the table outlives the window */
export async function dedupe_key(dedupe: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(dedupe)
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}

export async function send_cf(
  msgs: IMsg[],
  window_ms: number,
  delayed: boolean
): Promise<void> {
  for (const m of msgs) {
    const key = await dedupe_key(m.dedupe);
    const sent = await queue_send_once(key, window_ms, () =>
      send_envelope(m.id as EnvelopeKind, m.payload, delayed ? m.delay_s : 0)
    );
    if (!sent) {
      console.info(`${m.id}: dropped, its dedupe key is in the window`);
      continue;
    }
    console.info(`${m.id}: sent${delayed ? ` in ${m.delay_s ?? 0}s` : ""}`);
  }
  if (Math.random() * SWEEP_ONE_IN < 1) {
    await queue_dedupe_sweep(
      new Date(Date.now() - START_WINDOW_MS).toISOString()
    ).catch((err: unknown) => console.warn("queue_dedupe sweep failed", err));
  }
}

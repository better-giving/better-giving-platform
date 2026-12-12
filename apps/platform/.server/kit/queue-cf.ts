// the cloudflare queues transport: the same messages `enqueue`, `schedule` and
// `don_dist` send to qstash, put on the worker's QUEUE binding and run by the
// consumer in workers/queue.ts.
import {
  type EnvelopeKind,
  type IEnvelope,
  MAX_BODY_BYTES,
} from "@/queue/envelope";
import { MAX_DELAY_S } from "@/queue/registry";
import type { IMsg } from "@/queue/types";
import { worker_bindings } from "../cloudflare";
import {
  queue_dedupe_claim,
  queue_dedupe_release,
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

/** a claim past a day is long past any window, and the sweep takes it */
const SWEEP_AFTER_MS = 24 * 60 * 60 * 1000;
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

/**
 * sends each message once per `window_ms` of its dedupe key: the key is
 * claimed in postgres first (cloudflare queues has no dedupe of its own), and a
 * message whose key a send already holds is dropped, as qstash drops it. a send
 * that fails gives its claim back, so the producer's own retry goes out.
 */
export async function send_cf(
  msgs: IMsg[],
  window_ms: number,
  delayed: boolean
): Promise<void> {
  for (const m of msgs) {
    const key = await dedupe_key(m.dedupe);
    if (!(await queue_dedupe_claim(key, window_ms))) {
      console.info(`${m.id}: dropped, its dedupe key is in the window`);
      continue;
    }
    try {
      await send_envelope(
        m.id as EnvelopeKind,
        m.payload,
        delayed ? m.delay_s : 0
      );
    } catch (err) {
      await queue_dedupe_release(key).catch(() => {});
      throw err;
    }
    console.info(`${m.id}: sent${delayed ? ` in ${m.delay_s ?? 0}s` : ""}`);
  }
  if (Math.random() * SWEEP_ONE_IN < 1) {
    await queue_dedupe_sweep(
      new Date(Date.now() - SWEEP_AFTER_MS).toISOString()
    ).catch((err: unknown) => console.warn("queue_dedupe sweep failed", err));
  }
}

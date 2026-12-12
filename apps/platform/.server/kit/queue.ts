import { Client, Receiver, SignatureError } from "@upstash/qstash";
import { NPO_DIST } from "@/queue/envelope";
import { type Kind, type Lane, lane_of } from "@/queue/registry";
import type { IMsg } from "@/queue/types";
import { app, base_url, qstash, queue_transport, stage } from "../env";
import { send_cf } from "./queue-cf";

export const receiver = new Receiver({
  currentSigningKey: qstash.current_signing_key,
  nextSigningKey: qstash.next_signing_key,
});

export const client = new Client({ token: qstash.token });

/** how long qstash drops a message whose `deduplicationId` it has already
 * seen — on enqueue and publish alike. past it the same id sends again. */
export const DEDUPE_WINDOW_MS = 10 * 60 * 1000;

/** whether a message keyed on a write stamped at `at` would still be dropped
 * as a repeat. the enqueue follows the write, so this closes a little before
 * qstash's own window does. */
export const in_dedupe_window = (at: string | null, now = Date.now()) =>
  at != null && now - Date.parse(at) < DEDUPE_WINDOW_MS;

const donation_dist_q = client.queue({
  queueName: `${app.slug}-${stage}-don-dist-q`,
});

/**
 * one queue per lane (`lane_of` in `lib/queue/registry.ts`). each is FIFO with
 * one message in flight, so a notification on its backoff holds only other
 * notifications, never a split, a transfer or a cancel.
 *
 * qstash creates a queue on its first enqueue; nothing provisions the money
 * queue ahead of it.
 */
const queues: Record<Lane, ReturnType<typeof client.queue>> = {
  notice: client.queue({ queueName: `${app.slug}-${stage}-q` }),
  money: client.queue({ queueName: `${app.slug}-${stage}-money-q` }),
};

export async function enqueue(...msgs: IMsg[]) {
  if (queue_transport() === "cloudflare") {
    return send_cf(msgs, DEDUPE_WINDOW_MS, false);
  }
  for (const m of msgs) {
    const res = await queues[lane_of(m.id as Kind)].enqueueJSON({
      url: `${base_url}/api/q-handler/${m.id}`,
      body: m.payload,
      deduplicationId: m.dedupe,
      // a kind that declares no delivery config is at-most-once
      retries: m.retries ?? 0,
    });
    console.info(`${m.dedupe}: ${res.messageId}`);
  }
}

/**
 * a message that fires later, delivered on its own rather than through the queue.
 *
 * published, not enqueued: each queue is FIFO and delivers one message at a
 * time, waiting for each to succeed or fail before starting the next, so a
 * message parked at its head for days stalls everything in its lane —
 * which is why qstash documents `delay` on publish and not on enqueue. these
 * have no ordering relationship to anything anyway: each is a standalone timer
 * against one db row, and the handler re-reads that row at fire time rather
 * than trusting the payload.
 *
 * qstash's dedupe window (`DEDUPE_WINDOW_MS`) is far shorter than the delays
 * here, so `dedupe` does not protect the far end. a scheduled kind's handler
 * owns its own send-once gate.
 */
export async function schedule(...msgs: IMsg[]) {
  // queues has no FIFO head to stall, so a delayed message is just a delayed
  // send; one past its 24 hour hop is sent on by the consumer
  if (queue_transport() === "cloudflare") {
    return send_cf(msgs, DEDUPE_WINDOW_MS, true);
  }
  for (const m of msgs) {
    const res = await client.publishJSON({
      url: `${base_url}/api/q-handler/${m.id}`,
      body: m.payload,
      deduplicationId: m.dedupe,
      retries: m.retries ?? 0,
      delay: m.delay_s,
    });
    console.info(`${m.dedupe}: scheduled ${res.messageId} in ${m.delay_s}s`);
  }
}

export async function don_dist(
  destinations: { id: number; sttl: { id: string }; [k: string]: any }[]
) {
  if (queue_transport() === "cloudflare") {
    // a message of the npo-dist kind, deduped on the same key qstash gets
    return send_cf(
      destinations.map((dest) => ({
        id: NPO_DIST,
        payload: dest,
        dedupe: `${dest.sttl.id}_${dest.id}`,
      })),
      DEDUPE_WINDOW_MS,
      false
    );
  }
  for (const dest of destinations) {
    const res = await donation_dist_q.enqueueJSON({
      url: `${base_url}/api/q-don-dist/${dest.id}`,
      body: dest,
      deduplicationId: `${dest.sttl.id}_${dest.id}`,
      retries: 0,
    });
    console.info(`enqueue dist:${res.messageId}`);
  }
}

// throws Response(401) on failure
export async function verify_qstash(request: Request): Promise<string> {
  const signature = request.headers.get("upstash-signature");
  if (!signature) throw new Response("missing signature", { status: 401 });

  const body = await request.text();

  // verify throws SignatureError on a bad signature rather than returning false;
  // any other throw (no signing keys) is ours and stays a 500
  const is_valid = await receiver
    .verify({ body, signature, url: request.url })
    .catch((err: unknown) => {
      if (err instanceof SignatureError) {
        throw new Response("invalid signature", { status: 401 });
      }
      throw err;
    });

  // typed Promise<boolean>; fail closed if a release ever resolves false
  if (!is_valid) throw new Response("invalid signature", { status: 401 });

  return body;
}

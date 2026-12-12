// the cloudflare queues consumer: the `queue()` export of the worker entry.
// every message is an envelope (lib/queue/envelope.ts) that `send_cf` put on
// the QUEUE binding, and runs the same handler the qstash route runs
// (`run_handler`). retries are the registry's own per kind, driven here with
// `retry({ delaySeconds })` rather than the queue's single max_retries; the
// last failure is written to the dead letter queue by hand, so a kind with no
// retries still ends there on its first.
import { report_error } from "#/errors/report";
import { run_handler } from "#/routes/api.q-handler.$event/handlers";
import { type EnvelopeKind, NPO_DIST, parse_envelope } from "@/queue/envelope";
import { retries_of, retry_delay_s } from "@/queue/registry";
import type { IWorkerCtx } from "$/cloudflare";
import { queue_binding, send_envelope } from "$/kit/queue-cf";
import { with_db_scope } from "$/pg/db";

/** the slice of workerd's `Message` this consumer calls */
export interface IQueueMessage {
  id: string;
  body: unknown;
  /** deliveries so far, this one included: 1 on the first */
  attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface IQueueBatch {
  queue: string;
  messages: readonly IQueueMessage[];
}

/** the retries a message is driven through here; the config's max_retries sits
 * at the registry's highest, so only a crash or a timeout, which never reaches
 * `dead_letter`, runs the queue's own retries out into the config's dead
 * letter queue */
export const retries_for = (kind: EnvelopeKind): number =>
  kind === NPO_DIST ? 0 : retries_of(kind);

/** how long a message waits before the consumer tries to put it on again, when
 * handing it on for the time it has left fails */
const HAND_ON_RETRY_S = 60;

export async function run_queue(
  batch: IQueueBatch,
  ctx: IWorkerCtx
): Promise<void> {
  await with_db_scope(ctx, async () => {
    for (const message of batch.messages) {
      await run_message(batch.queue, message);
    }
  });
}

async function run_message(queue: string, m: IQueueMessage): Promise<void> {
  const envelope = parse_envelope(m.body);
  if (!envelope) {
    // a retry cannot make it one, and nothing in it is safe to print
    report_error(new Error("queue message is not an envelope"), {
      queue,
      message_id: m.id,
      attempts: m.attempts,
    });
    m.ack();
    return;
  }
  const { kind, payload, not_before } = envelope;

  const wait_s = Math.ceil(((not_before ?? 0) - Date.now()) / 1000);
  if (wait_s > 0) {
    // not due: a send is held 24 hours at most, so it is sent on for the rest
    try {
      await send_envelope(kind, payload, wait_s);
      m.ack();
    } catch (err) {
      console.warn({ event: "queue_hand_on_failed", kind, message_id: m.id });
      report_error(err, { event: kind, message_id: m.id });
      m.retry({ delaySeconds: HAND_ON_RETRY_S });
    }
    return;
  }

  const retries = retries_for(kind);
  // this driver gives a message `retries + 1` deliveries and dead-letters it on
  // the last. one past that is the queue redelivering a message whose consumer
  // died before acking (a deploy, a cpu kill): the handler may have run, and
  // qstash never redelivered an at-most-once kind, so it is not run again
  if (m.attempts > retries + 1) {
    await dead_letter(m, envelope, new Error("redelivered past its attempts"));
    return;
  }
  try {
    await run_handler(kind, payload, { last: m.attempts > retries });
    m.ack();
  } catch (err) {
    if (kind !== NPO_DIST && m.attempts <= retries) {
      const delaySeconds = retry_delay_s(kind, m.attempts);
      console.warn({
        event: "queue_retry",
        kind,
        message_id: m.id,
        attempts: m.attempts,
        delay_s: delaySeconds,
      });
      m.retry({ delaySeconds });
      return;
    }
    await dead_letter(m, envelope, err);
  }
}

/** the last failure: the envelope goes to the dead letter queue, which is
 * where a qstash message ended too, and bugsink hears of it by event name and
 * the queue's message id. never the payload, the dedupe key or the error's
 * text, which can carry an email address (`r_id` is one). */
async function dead_letter(
  m: IQueueMessage,
  envelope: { kind: EnvelopeKind; payload: unknown },
  err: unknown
): Promise<void> {
  try {
    await queue_binding("QUEUE_DLQ").send(
      { ...envelope, failed_attempts: m.attempts },
      { contentType: "json" }
    );
  } catch (dlq_err) {
    // keep the message rather than lose it: the queue's own retries, and its
    // own dead letter queue past them, take over
    report_error(dlq_err, { event: envelope.kind, message_id: m.id });
    m.retry({ delaySeconds: HAND_ON_RETRY_S });
    return;
  }
  report_error(new Error(`queue message ${envelope.kind} failed`), {
    event: envelope.kind,
    message_id: m.id,
    attempts: m.attempts,
    cause: err instanceof Error ? err.name : typeof err,
  });
  m.ack();
}

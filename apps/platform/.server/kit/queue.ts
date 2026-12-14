import { Client, Receiver, SignatureError } from "@upstash/qstash";
import { NPO_DIST } from "@/queue/envelope";
import type { IMsg } from "@/queue/types";
import { qstash } from "../env";
import { send_cf } from "./queue-cf";

export const receiver = new Receiver({
  currentSigningKey: qstash.current_signing_key,
  nextSigningKey: qstash.next_signing_key,
});

/** no longer a producer for the job queue: the grants cron route still
 * publishes its 24 hour follow-up through it */
export const client = new Client({ token: qstash.token });

/** how long a dedupe key holds a send: qstash's own window, kept so a repeat
 * means what it always did. past it the same key sends again. */
export const DEDUPE_WINDOW_MS = 10 * 60 * 1000;

/** whether a message keyed on a write stamped at `at` would still be dropped
 * as a repeat. the enqueue follows the write, so this closes a little before
 * the window does. */
export const in_dedupe_window = (at: string | null, now = Date.now()) =>
  at != null && now - Date.parse(at) < DEDUPE_WINDOW_MS;

/** puts each message on the worker's queue, once per dedupe key and window */
export async function enqueue(...msgs: IMsg[]) {
  await send_cf(msgs, DEDUPE_WINDOW_MS, false);
}

/**
 * a message that fires later: the same send, held `delay_s` by the queue. past
 * the queue's 24 hour hop the consumer sends it on for what is left.
 *
 * `DEDUPE_WINDOW_MS` is far shorter than the delays here, so `dedupe` does not
 * protect the far end. a scheduled kind's handler owns its own send-once gate.
 */
export async function schedule(...msgs: IMsg[]) {
  await send_cf(msgs, DEDUPE_WINDOW_MS, true);
}

/** the per-npo split of a settlement: one message per destination */
export async function don_dist(
  destinations: { id: number; sttl: { id: string }; [k: string]: any }[]
) {
  await send_cf(
    destinations.map((dest) => ({
      id: NPO_DIST,
      payload: dest,
      dedupe: `${dest.sttl.id}_${dest.id}`,
    })),
    DEDUPE_WINDOW_MS,
    false
  );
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

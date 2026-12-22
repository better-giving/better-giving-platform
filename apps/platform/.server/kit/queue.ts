import { NPO_DIST } from "@/queue/envelope";
import type { IMsg } from "@/queue/types";
import { send_cf } from "./queue-cf";

/** how long a dedupe key holds a send: past it, the same key sends again. */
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

/** `enqueue`, once per dedupe key for a day: for a send whose repeats can be
 * hours apart */
export async function enqueue_daily(...msgs: IMsg[]) {
  await send_cf(msgs, 24 * 60 * 60 * 1000, false);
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

import { vi } from "vitest";
import {
  type EnvelopeKind,
  type IEnvelope,
  MAX_BODY_BYTES,
  NPO_DIST,
  parse_envelope,
} from "@/queue/envelope";
import { MAX_DELAY_S } from "@/queue/registry";
import type { IMsg } from "@/queue/types";
import type { IQueueBinding } from "$/kit/queue-cf";

export interface ICapturedQueueEvent {
  id: string;
  payload: any;
  not_before?: number;
  options?: { contentType?: "json"; delaySeconds?: number };
}

const DEDUPE_WINDOW_MS = 10 * 60 * 1000;
const default_in_dedupe_window = (at: string | null, now = Date.now()) =>
  at != null && now - Date.parse(at) < DEDUPE_WINDOW_MS;

const events: ICapturedQueueEvent[] = [];
const seen_dedupes = new Set<string>();

/** Local Cloudflare QUEUE binding stand-in for browser integration tests. */
export const local_queue_binding: IQueueBinding = {
  async send(body, options) {
    const env = parse_envelope(body);
    if (!env) throw new Error("queue fixture received invalid envelope");
    events.push({
      id: env.kind,
      payload: env.payload,
      ...(env.not_before !== undefined ? { not_before: env.not_before } : {}),
      options,
    });
  },
};

export function get_queue_events(): ICapturedQueueEvent[] {
  return events;
}

export function clear_queue_events(): void {
  events.length = 0;
  seen_dedupes.clear();
}

async function send_one(
  kind: EnvelopeKind,
  payload: unknown,
  dedupe: string,
  delay_s = 0
): Promise<void> {
  if (seen_dedupes.has(dedupe)) return;
  const hop = Math.min(delay_s, MAX_DELAY_S);
  const body: IEnvelope = {
    kind,
    payload,
    ...(delay_s > MAX_DELAY_S && { not_before: Date.now() + delay_s * 1000 }),
  };
  const size = new TextEncoder().encode(JSON.stringify(body)).byteLength;
  if (size > MAX_BODY_BYTES) {
    throw new Error(`queue message ${kind} is ${size} bytes, over the limit`);
  }
  seen_dedupes.add(dedupe);
  await local_queue_binding.send(body, {
    contentType: "json",
    ...(hop > 0 ? { delaySeconds: hop } : {}),
  });
}

/** Mock module for `$/kit/queue` backed by the local Cloudflare queue fixture. */
export function make_queue_mock(opts?: { in_dedupe_window?: boolean }) {
  return {
    DEDUPE_WINDOW_MS,
    in_dedupe_window:
      opts?.in_dedupe_window !== undefined
        ? () => opts.in_dedupe_window
        : default_in_dedupe_window,
    enqueue: vi.fn(async (...msgs: IMsg[]) => {
      for (const m of msgs) {
        await send_one(m.id as EnvelopeKind, m.payload, m.dedupe, 0);
      }
    }),
    schedule: vi.fn(async (...msgs: IMsg[]) => {
      for (const m of msgs) {
        await send_one(
          m.id as EnvelopeKind,
          m.payload,
          m.dedupe,
          m.delay_s ?? 0
        );
      }
    }),
    don_dist: vi.fn(
      async (
        destinations: { id: number; sttl: { id: string }; [k: string]: any }[]
      ) => {
        for (const dest of destinations) {
          await send_one(NPO_DIST, dest, `${dest.sttl.id}_${dest.id}`, 0);
        }
      }
    ),
  };
}

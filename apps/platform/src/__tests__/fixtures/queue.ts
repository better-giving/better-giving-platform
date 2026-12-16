import { vi } from "vitest";
import { NPO_DIST, parse_envelope } from "@/queue/envelope";
import type { IMsg } from "@/queue/types";
import type { IQueueBinding } from "$/kit/queue-cf";

export interface ICapturedQueueEvent {
  id: string;
  payload: any;
  options?: { contentType?: "json"; delaySeconds?: number };
}

const events: ICapturedQueueEvent[] = [];

/** Local Cloudflare QUEUE binding stand-in for browser integration tests. */
export const local_queue_binding: IQueueBinding = {
  async send(body, options) {
    const env = parse_envelope(body);
    if (!env) throw new Error("queue fixture received invalid envelope");
    events.push({ id: env.kind, payload: env.payload, options });
  },
};

export function get_queue_events(): ICapturedQueueEvent[] {
  return events;
}

export function clear_queue_events(): void {
  events.length = 0;
}

/** Mock module for `$/kit/queue` backed by the local Cloudflare queue fixture. */
export function make_queue_mock(opts?: { in_dedupe_window?: boolean }) {
  return {
    enqueue: vi.fn(async (...msgs: IMsg[]) => {
      for (const m of msgs) {
        await local_queue_binding.send(
          { kind: m.id, payload: m.payload },
          { contentType: "json" }
        );
      }
    }),
    schedule: vi.fn(async (...msgs: IMsg[]) => {
      for (const m of msgs) {
        await local_queue_binding.send(
          { kind: m.id, payload: m.payload },
          {
            contentType: "json",
            ...(m.delay_s ? { delaySeconds: m.delay_s } : {}),
          }
        );
      }
    }),
    don_dist: vi.fn(
      async (destinations: { id: number; sttl: { id: string } }[]) => {
        for (const dest of destinations) {
          await local_queue_binding.send(
            { kind: NPO_DIST, payload: dest },
            { contentType: "json" }
          );
        }
      }
    ),
    ...(opts?.in_dedupe_window !== undefined
      ? { in_dedupe_window: () => opts.in_dedupe_window }
      : {}),
  };
}

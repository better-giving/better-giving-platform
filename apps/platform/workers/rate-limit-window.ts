import { DurableObject } from "cloudflare:workers";

// the one host-wide limit (rule 11), as a Durable Object because the Workers
// rate limit binding counts per location and takes only 10 or 60 second
// periods. a single instance is the point here: every caller shares one bucket.

export interface IWindowState {
  /** ms epoch of the hit that opened the window */
  start: number;
  count: number;
}

export interface IWindowVerdict {
  ok: boolean;
  /** whole seconds until the window closes */
  retry_after: number;
}

/** a fixed window that opens on its first hit and closes `window_ms` later.
 * every attempt counts, as the firewall rule it replaces counted. */
export const take_from_window = (
  prev: IWindowState | undefined,
  now: number,
  limit: number,
  window_ms: number
): { state: IWindowState; verdict: IWindowVerdict } => {
  const open = prev && now - prev.start < window_ms ? prev : undefined;
  const state = { start: open?.start ?? now, count: (open?.count ?? 0) + 1 };
  const retry_after = Math.max(
    1,
    Math.ceil((state.start + window_ms - now) / 1000)
  );
  return { state, verdict: { ok: state.count <= limit, retry_after } };
};

const KEY = "window";

export class RateLimitWindow extends DurableObject {
  // storage reads and writes hold the object's input gate, so two hits never
  // read the same count
  async hit(limit: number, window_s: number): Promise<IWindowVerdict> {
    const prev = await this.ctx.storage.get<IWindowState>(KEY);
    const { state, verdict } = take_from_window(
      prev,
      Date.now(),
      limit,
      window_s * 1000
    );
    await this.ctx.storage.put(KEY, state);
    return verdict;
  }
}

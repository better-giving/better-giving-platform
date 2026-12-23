import { describe, expect, test } from "vitest";
import { fetch_transport, post_signed, reason_of } from "./webhook-send";

const public_dns = {
  resolve4: ((_h: string, cb: (e: null, a: string[]) => void) =>
    cb(null, ["93.184.216.34"])) as never,
  resolve6: ((_h: string, cb: (e: null, a: string[]) => void) =>
    cb(null, [])) as never,
};

/** a fetch that never answers, and fails the way the platform's does when its
 * signal fires: with the signal's own reason */
const stalled_fetch = (seen: { signal?: AbortSignal | null }) =>
  ((_url: string, init?: RequestInit) => {
    seen.signal = init?.signal;
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(init.signal?.reason)
      );
    });
  }) as unknown as typeof fetch;

describe("fetch transport timeout", () => {
  test("a TimeoutError is a timeout", () => {
    expect(reason_of(new DOMException("timed out", "TimeoutError"))).toBe(
      "timeout"
    );
  });

  test("a send that never answers comes back as a timeout, not as unreachable", async () => {
    const seen: { signal?: AbortSignal | null } = {};
    const result = await post_signed(
      "https://hooks.example.com/x",
      "evt_1",
      "{}",
      ["whsec_test"],
      {
        transport: fetch_transport({
          dns: public_dns,
          fetch: stalled_fetch(seen),
          timeout_ms: 20,
        }),
      }
    );
    expect(result).toEqual({ status: null, reason: "timeout", excerpt: "" });
    // the signal that fired is the one handed to fetch
    expect(seen.signal?.aborted).toBe(true);
  });

  test("fetch is called with manual redirects and the timeout signal", async () => {
    const calls: RequestInit[] = [];
    const ok = (async (_u: string, init?: RequestInit) => {
      calls.push(init ?? {});
      return new Response("ok");
    }) as unknown as typeof fetch;
    await post_signed("https://hooks.example.com/x", "evt_2", "{}", ["w"], {
      transport: fetch_transport({ dns: public_dns, fetch: ok }),
    });
    expect(calls[0]?.redirect).toBe("manual");
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
  });
});

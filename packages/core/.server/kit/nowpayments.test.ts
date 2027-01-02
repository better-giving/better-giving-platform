import { afterEach, describe, expect, test, vi } from "vitest";

const bindings = vi.hoisted(() => ({
  current: undefined as
    | {
        NOWPAYMENTS_RELAY?: { fetch(req: Request): Promise<Response> };
        HOSTING_CONTROL?: { fetch(req: Request): Promise<Response> };
      }
    | undefined,
}));
vi.mock("../cloudflare", () => ({ worker_bindings: () => bindings.current }));
vi.mock("../env", () => ({
  nowpayments: { api_key: "key", api_url: "https://np.invalid" },
}));

import { np } from "./nowpayments";

const codes = async (_req: Request) => new Response('{"currencies":["btc"]}');

afterEach(() => {
  bindings.current = undefined;
});

// nowpayments refuses requests sent from a Worker, so a deployed one that skips
// its relay is told every coin is unavailable
describe("where np sends a request", () => {
  test("through the NOWPAYMENTS_RELAY binding, never the global fetch", async () => {
    const global_fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("global fetch"));
    const relay = vi.fn(codes);
    bindings.current = { NOWPAYMENTS_RELAY: { fetch: relay } };

    expect(await np.currencies()).toEqual(["btc"]);
    expect(relay.mock.calls[0]?.[0].url).toBe(
      "https://np.invalid/v1/currencies"
    );
    expect(global_fetch).not.toHaveBeenCalled();
  });

  test("fails instead of calling nowpayments directly when a worker lacks the binding", async () => {
    const global_fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("global fetch"));
    // any binding at all says a worker, not one binding in particular; the
    // workers mock binds nothing
    bindings.current = { HOSTING_CONTROL: { fetch: codes } };

    await expect(np.currencies()).rejects.toThrow("NOWPAYMENTS_RELAY");
    expect(global_fetch).not.toHaveBeenCalled();
  });

  test("through the global fetch where there are no worker bindings at all", async () => {
    const global_fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => codes(input as Request));

    expect(await np.currencies()).toEqual(["btc"]);
    expect(global_fetch).toHaveBeenCalledTimes(1);
  });

  // the workers mock under vitest binds nothing, so the call goes direct
  test("through the global fetch when the bindings hold nothing", async () => {
    const global_fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => codes(input as Request));
    bindings.current = {};

    expect(await np.currencies()).toEqual(["btc"]);
    expect(global_fetch).toHaveBeenCalledTimes(1);
  });
});

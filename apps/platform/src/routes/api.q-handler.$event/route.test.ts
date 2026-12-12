import { beforeEach, describe, expect, test, vi } from "vitest";

const verify_qstash = vi.hoisted(() => vi.fn());
const run_handler = vi.hoisted(() => vi.fn());

vi.mock("$/kit/queue", () => ({ verify_qstash }));
vi.mock("./handlers", () => ({
  run_handler,
  // the real one is `Object.hasOwn(handlers, event)`
  is_kind: (event: string) => ["tip-received", "reg-updated"].includes(event),
}));

const { action } = await import("./route");

const call = (event: string, headers: Record<string, string> = {}) =>
  action({
    request: new Request(`https://app.test/api/q-handler/${event}`, {
      method: "POST",
      headers,
    }),
    params: { event },
    context: {},
  } as never) as Promise<Response>;

beforeEach(() => {
  vi.clearAllMocks();
  verify_qstash.mockResolvedValue('{"id":"t1"}');
  run_handler.mockResolvedValue(undefined);
});

describe("api.q-handler.$event action", () => {
  test("an unknown event answers 400 and runs nothing", async () => {
    const res = await call("nope");

    expect(res.status).toBe(400);
    expect(run_handler).not.toHaveBeenCalled();
  });

  test("runs the shared handler with the parsed body and answers ok", async () => {
    const res = await call("tip-received");

    expect(res.status).toBe(200);
    expect(run_handler).toHaveBeenCalledWith(
      "tip-received",
      { id: "t1" },
      { last: false }
    );
  });

  // tip-received takes 3 retries; qstash counts the ones already made
  test("a delivery is last once the retries made reach the kind's retries", async () => {
    await call("tip-received", { "upstash-retried": "2" });
    await call("tip-received", { "upstash-retried": "3" });
    // reg-updated takes none, so its first delivery is its last
    await call("reg-updated", { "upstash-retried": "0" });

    expect(run_handler.mock.calls.map((c) => c[2])).toEqual([
      { last: false },
      { last: true },
      { last: true },
    ]);
  });

  test("a bad signature stops it before any handler runs", async () => {
    verify_qstash.mockRejectedValue(new Response("invalid", { status: 401 }));

    await expect(call("tip-received")).rejects.toBeInstanceOf(Response);
    expect(run_handler).not.toHaveBeenCalled();
  });
});

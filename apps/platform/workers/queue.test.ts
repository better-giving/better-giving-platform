import { beforeEach, describe, expect, test, vi } from "vitest";

const claims = vi.hoisted(() => new Set<string>());
const claim = vi.hoisted(() => vi.fn());
vi.mock("$/pg/queries/queue-dedupe", () => ({
  queue_dedupe_claim: claim,
  START_WINDOW_MS: 30 * 24 * 60 * 60 * 1000,
}));

const run_handler = vi.hoisted(() => vi.fn());
const report_error = vi.hoisted(() => vi.fn());
const send_envelope = vi.hoisted(() => vi.fn());
const dlq_send = vi.hoisted(() => vi.fn());
const with_db_scope = vi.hoisted(() =>
  vi.fn(async (_ctx: unknown, fn: () => Promise<unknown>) => fn())
);

vi.mock("#/routes/api.q-handler.$event/handlers", () => ({
  run_handler,
  recover_npo: async () => {
    throw new Error("no committed distribution");
  },
}));
vi.mock("#/errors/report", () => ({ report_error }));
vi.mock("$/pg/db", () => ({ with_db_scope }));
vi.mock("$/kit/queue-cf", async (original) => ({
  ...(await original<typeof import("$/kit/queue-cf")>()),
  send_envelope,
  queue_binding: (name: string) => {
    if (name !== "QUEUE_DLQ") throw new Error(`unexpected binding ${name}`);
    return { send: dlq_send };
  },
}));

const { run_queue, retries_for } = await import("./queue");
const { KINDS, retries_of, DEFAULT_BACKOFF_S } =
  await import("@/queue/registry");

const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() };

const message = (body: unknown, attempts = 1) => ({
  id: "msg-1",
  body,
  attempts,
  ack: vi.fn(),
  retry: vi.fn(),
});
const run = (m: ReturnType<typeof message>) =>
  run_queue({ queue: "bg-platform-staging-queue", messages: [m] }, ctx);

beforeEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  claims.clear();
  claim.mockImplementation(async (key: string) => {
    if (claims.has(key)) return false;
    claims.add(key);
    return true;
  });
  run_handler.mockResolvedValue(undefined);
  send_envelope.mockResolvedValue(undefined);
  dlq_send.mockResolvedValue(undefined);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("run_queue", () => {
  test("runs the handler in one db scope for the batch and acks the message", async () => {
    const m = message({ kind: "tip-received", payload: { id: "t1" } });

    await run(m);

    expect(with_db_scope).toHaveBeenCalledTimes(1);
    expect(run_handler).toHaveBeenCalledWith(
      "tip-received",
      { id: "t1" },
      { last: false }
    );
    expect(m.ack).toHaveBeenCalledOnce();
    expect(m.retry).not.toHaveBeenCalled();
  });

  test("a failure with retries left retries with that kind's backoff and does not ack", async () => {
    run_handler.mockRejectedValue(new Error("smtp down"));
    const first = message({ kind: "tip-received", payload: {} }, 1);
    const third = message({ kind: "tip-received", payload: {} }, 3);

    await run(first);
    await run(third);

    expect(first.retry).toHaveBeenCalledWith({
      delaySeconds: DEFAULT_BACKOFF_S[0],
    });
    expect(third.retry).toHaveBeenCalledWith({
      delaySeconds: DEFAULT_BACKOFF_S[2],
    });
    expect(first.ack).not.toHaveBeenCalled();
    expect(dlq_send).not.toHaveBeenCalled();
    expect(report_error).not.toHaveBeenCalled();
  });

  test("a kind's own backoff table wins over the default", async () => {
    run_handler.mockRejectedValue(new Error("paypal down"));
    const m = message(
      { kind: "paypal-order-capture", payload: { order_id: "O-1" } },
      5
    );

    await run(m);

    expect(m.retry).toHaveBeenCalledWith({ delaySeconds: 24 * 60 * 60 });
  });

  test("the attempt after the last retry is told it is last", async () => {
    const retries = retries_of("tip-received");

    await run(message({ kind: "tip-received", payload: {} }, retries));
    await run(message({ kind: "tip-received", payload: {} }, retries + 1));

    expect(run_handler.mock.calls.map((c) => c[2])).toEqual([
      { last: false },
      { last: true },
    ]);
  });

  test("the last failure goes to the dead letter queue, is reported without personal data, and acks", async () => {
    run_handler.mockRejectedValue(new Error("550 rejected: a@b.test"));
    const m = message(
      { kind: "reg-created", payload: { id: "r1", r_id: "a@b.test" } },
      retries_of("reg-created") + 1
    );

    await run(m);

    expect(dlq_send).toHaveBeenCalledWith(
      {
        kind: "reg-created",
        payload: { id: "r1", r_id: "a@b.test" },
        failed_attempts: 4,
      },
      { contentType: "json" }
    );
    expect(m.ack).toHaveBeenCalledOnce();
    expect(m.retry).not.toHaveBeenCalled();
    expect(report_error).toHaveBeenCalledOnce();
    const [err, context] = report_error.mock.calls[0] as [Error, object];
    expect(context).toEqual({
      event: "reg-created",
      message_id: "msg-1",
      attempts: 4,
      cause: "Error",
    });
    // neither the report nor the log carries the address
    expect(JSON.stringify([err.message, context])).not.toContain("a@b.test");
  });

  test("a settlement untouched by an interrupted batch starts on redelivery", async () => {
    const body = {
      kind: "npo-don-dist",
      payload: { id: 7, prnt: { id: "d1" } },
    };
    const m = message(body, 2);
    await run(m);
    expect(run_handler).toHaveBeenCalledWith(body.kind, body.payload, {
      last: true,
    });
    expect(m.ack).toHaveBeenCalledOnce();
    expect(dlq_send).not.toHaveBeenCalled();
    await run(message(body, 3));
    await run({ ...message(body), id: "different-id" });
    expect(run_handler).toHaveBeenCalledOnce();
    expect(dlq_send).toHaveBeenCalledTimes(2);
  });

  test("a different destination of the same donation still runs", async () => {
    for (const id of [7, 8]) {
      await run(
        message(
          { kind: "npo-don-dist", payload: { id, prnt: { id: "d1" } } },
          2
        )
      );
    }
    expect(run_handler).toHaveBeenCalledTimes(2);
    expect(dlq_send).not.toHaveBeenCalled();
  });

  test("a failed start claim retries without invoking settlement", async () => {
    claim.mockRejectedValueOnce(new Error("unavailable"));
    const body = {
      kind: "npo-don-dist",
      payload: { id: 7, prnt: { id: "d1" } },
    };
    const m = message(body);
    await run(m);
    expect(m.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    expect(m.ack).not.toHaveBeenCalled();
    expect(run_handler).not.toHaveBeenCalled();
    await run(message(body, 2));
    expect(run_handler).toHaveBeenCalledOnce();
  });

  test("missing settlement identity cannot take a claim or run", async () => {
    await run(message({ kind: "npo-don-dist", payload: { id: 7 } }));
    expect(claim).not.toHaveBeenCalled();
    expect(run_handler).not.toHaveBeenCalled();
    expect(dlq_send).toHaveBeenCalledOnce();
  });

  test("a retryable job past its budget is dead-lettered", async () => {
    await run(
      message(
        { kind: "tip-received", payload: {} },
        retries_of("tip-received") + 2
      )
    );
    expect(run_handler).not.toHaveBeenCalled();
    expect(dlq_send).toHaveBeenCalledOnce();
    expect(report_error).toHaveBeenCalledOnce();
  });

  test("a prior start blocks replay even if dead lettering failed", async () => {
    const body = { kind: "reg-updated", payload: {} };
    run_handler.mockRejectedValueOnce(new Error("interrupted"));
    dlq_send.mockRejectedValueOnce(new Error("dlq down"));
    const first = message(body);
    await run(first);
    expect(first.ack).not.toHaveBeenCalled();
    expect(first.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    const second = message(body, 2);
    await run(second);
    expect(run_handler).toHaveBeenCalledOnce();
    expect(dlq_send).toHaveBeenCalledTimes(2);
    expect(second.ack).toHaveBeenCalledOnce();
  });

  test("a kind with no retries is dead-lettered on its first failure", async () => {
    run_handler.mockRejectedValue(new Error("boom"));
    expect(retries_of("reg-updated")).toBe(0);
    const m = message({ kind: "reg-updated", payload: { id: 1 } }, 1);

    await run(m);

    expect(dlq_send).toHaveBeenCalledOnce();
    expect(m.ack).toHaveBeenCalledOnce();
  });

  test("the npo split is at-most-once as on its qstash queue", async () => {
    run_handler.mockRejectedValue(new Error("boom"));
    const m = message(
      { kind: "npo-don-dist", payload: { id: 7, prnt: { id: "d1" } } },
      1
    );

    await run(m);

    expect(retries_for("npo-don-dist")).toBe(0);
    expect(dlq_send).toHaveBeenCalledOnce();
    expect(m.retry).not.toHaveBeenCalled();
  });

  test("a dead letter queue that refuses keeps the message: retried, not acked, not lost", async () => {
    run_handler.mockRejectedValue(new Error("boom"));
    dlq_send.mockRejectedValue(new Error("dlq down"));
    const m = message({ kind: "reg-updated", payload: {} }, 1);

    await run(m);

    expect(m.ack).not.toHaveBeenCalled();
    expect(m.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
  });

  test.each([
    ["not an object", "text"],
    ["null", null],
    ["no kind", { payload: {} }],
    ["an unknown kind", { kind: "nope", payload: {} }],
    ["a kind off the prototype", { kind: "constructor", payload: {} }],
    [
      "a bad not_before",
      { kind: "tip-received", payload: {}, not_before: "x" },
    ],
  ])(
    "a malformed body (%s) acks and reports, running nothing",
    async (_n, body) => {
      const m = message(body);

      await run(m);

      expect(m.ack).toHaveBeenCalledOnce();
      expect(m.retry).not.toHaveBeenCalled();
      expect(run_handler).not.toHaveBeenCalled();
      expect(report_error).toHaveBeenCalledOnce();
      expect(report_error.mock.calls[0]?.[1]).toEqual({
        queue: "bg-platform-staging-queue",
        message_id: "msg-1",
        attempts: 1,
      });
    }
  );

  test("a message not yet due is sent on for the time left, acked, and not run", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-02T00:00:00Z"));
    const due = Date.parse("2027-01-03T12:00:00Z");
    const m = message({
      kind: "don-match-chase",
      payload: { id: "d1" },
      not_before: due,
    });

    await run(m);
    vi.useRealTimers();

    expect(send_envelope).toHaveBeenCalledWith(
      "don-match-chase",
      { id: "d1" },
      36 * 60 * 60
    );
    expect(m.ack).toHaveBeenCalledOnce();
    expect(run_handler).not.toHaveBeenCalled();
  });

  test("a message that is due runs", async () => {
    const m = message({
      kind: "don-match-chase",
      payload: { id: "d1" },
      not_before: Date.now() - 1000,
    });

    await run(m);

    expect(run_handler).toHaveBeenCalledOnce();
    expect(send_envelope).not.toHaveBeenCalled();
  });

  test("a failed hand-on retries the message rather than losing it", async () => {
    send_envelope.mockRejectedValue(new Error("queue down"));
    const m = message({
      kind: "don-match-chase",
      payload: {},
      not_before: Date.now() + 60_000,
    });

    await run(m);

    expect(m.ack).not.toHaveBeenCalled();
    expect(m.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
  });

  test("one failing message does not stop the rest of the batch", async () => {
    run_handler.mockRejectedValueOnce(new Error("boom"));
    const bad = message({ kind: "reg-updated", payload: {} });
    const good = message({ kind: "tip-received", payload: {} });

    await run_queue({ queue: "q", messages: [bad, good] }, ctx);

    expect(bad.ack).toHaveBeenCalledOnce();
    expect(run_handler).toHaveBeenNthCalledWith(
      2,
      "tip-received",
      {},
      { last: false }
    );
    expect(good.ack).toHaveBeenCalledOnce();
  });
});

test("retry_delay_s steps through the table, holds its last step, and honours a kind's own", async () => {
  const { retry_delay_s } = await import("@/queue/registry");

  expect(DEFAULT_BACKOFF_S).toEqual([30, 300, 1800, 7200, 21600]);
  expect(
    DEFAULT_BACKOFF_S.map((_, i) => retry_delay_s("tip-received", i + 1))
  ).toEqual(DEFAULT_BACKOFF_S);
  expect(retry_delay_s("tip-received", 99)).toBe(DEFAULT_BACKOFF_S.at(-1));
  expect(retry_delay_s("paypal-order-capture", 1)).toBe(60);
  expect(retry_delay_s("paypal-order-capture", 5)).toBe(24 * 60 * 60);
});

test("every kind has a backoff step for each retry it takes", async () => {
  const { retry_delay_s } = await import("@/queue/registry");
  for (const kind of KINDS) {
    for (let n = 1; n <= retries_of(kind); n++) {
      const s = retry_delay_s(kind, n);
      expect(s, `${kind} retry ${n}`).toBeGreaterThan(0);
      expect(s).toBeLessThanOrEqual(24 * 60 * 60);
    }
  }
});

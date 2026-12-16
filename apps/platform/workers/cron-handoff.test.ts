import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { handoff_crons } from "./cron-plan";

const send = vi.hoisted(() => vi.fn());
const poll = vi.hoisted(() => vi.fn());
const dead = vi.hoisted(() => vi.fn());
vi.mock("$/kit/queue", () => ({ schedule: send }));
vi.mock("$/kit/queue-cf", () => ({ queue_binding: () => ({ send: dead }) }));
vi.mock("$/pg/db", () => ({
  with_db_scope: (_ctx: unknown, fn: () => unknown) => fn(),
}));
vi.mock("#/routes/api.cron.owed-notices/handler", () => ({ index: poll }));
vi.mock("#/routes/api.cron.grants/handler", () => ({ index: vi.fn() }));
vi.mock("#/routes/api.cron.partner-events/tick", () => ({
  partner_events_tick: vi.fn(),
}));
vi.mock("#/routes/api.q-handler.$event/handlers", () => ({
  run_handler: vi.fn(),
}));
vi.mock("#/errors/report", () => ({ report_error: vi.fn() }));
const { run_scheduled } = await import("./scheduled");
const { run_queue } = await import("./queue");
const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() };
const at = Date.UTC(2026, 11, 15, 12, 15);
const cron = "*/15 * * * *";
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CRON_JOBS", "owed-notices");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at + 900000);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function consume(attempts = 1, time = at, job = "owed-notices") {
  const m = {
    id: "local",
    attempts,
    body: { kind: "cron-tick", payload: { job, at: time } },
    ack: vi.fn(),
    retry: vi.fn(),
  };
  await run_queue({ queue: "test", messages: [m] }, ctx);
  return m;
}

test("the first switch adds only the quarter-hour poll and leaves existing staging jobs alone", async () => {
  expect(handoff_crons("grants-execute,partner-events")).toEqual([]);
  expect(handoff_crons("grants-execute,partner-events, owed-notices")).toEqual([
    cron,
  ]);
  await run_scheduled(cron, ctx, "", at);
  expect(send).not.toHaveBeenCalled();
  await run_scheduled(cron, ctx, undefined, at);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    id: "cron-tick",
    payload: { job: "owed-notices", at },
    dedupe: "cron.owed-notices_" + at,
    delay_s: 0,
  });
  expect((await consume()).ack).toHaveBeenCalledOnce();
  expect(poll).toHaveBeenCalledOnce();
});

test("a rejected enqueue fails the trigger and a repeat keeps the same slot", async () => {
  send.mockRejectedValueOnce(new Error("busy"));
  await expect(run_scheduled(cron, ctx, undefined, at)).rejects.toThrow("busy");
  await run_scheduled(cron, ctx, undefined, at);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  await run_scheduled(cron, ctx, undefined, at + 900000);
  expect(send.mock.calls[2]?.[0].dedupe).not.toBe(
    send.mock.calls[0]?.[0].dedupe
  );
});

test("malformed, off-slot, future and disabled messages cannot poll", async () => {
  for (const time of [NaN, at + 60000, at + 1800000]) await consume(1, time);
  await consume(1, at, "unknown");
  vi.stubEnv("CRON_JOBS", "");
  await consume();
  expect(dead).toHaveBeenCalledTimes(5);
  expect(poll).not.toHaveBeenCalled();
});

test("poll failures retry three times, then park without running a fifth time", async () => {
  poll.mockRejectedValue(new Error("offline"));
  for (const attempt of [1, 2, 3]) {
    const m = await consume(attempt);
    expect(m.retry).toHaveBeenCalledOnce();
    expect(m.ack).not.toHaveBeenCalled();
  }
  dead.mockRejectedValueOnce(new Error("unavailable"));
  expect((await consume(4)).retry).toHaveBeenCalledOnce();
  expect((await consume(5)).ack).toHaveBeenCalledOnce();
  expect(poll).toHaveBeenCalledTimes(4);
  expect(dead).toHaveBeenCalledTimes(2);
});

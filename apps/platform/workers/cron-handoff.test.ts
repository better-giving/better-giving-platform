import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { HANDOFF } from "./cron-plan";
const claim = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("$/pg/queries/queue-dedupe", () => ({
  queue_dedupe_claim: claim,
  START_WINDOW_MS: 2592000000,
}));
vi.mock("#/routes/api.cron.currencies/handler", () => ({ index: refresh }));
const other = vi.hoisted(() => ({
  "wise-returns": vi.fn(),
  "owed-notices": vi.fn(),
  commissions: vi.fn(async () => ({ statusCode: 200 })),
  "nav-update": vi.fn(),
  "savings-snapshot": vi.fn(),
  "connector-sweep": vi.fn(),
}));
vi.mock("#/routes/api.cron.wise-returns/handler", () => ({
  index: other["wise-returns"],
}));
vi.mock("#/routes/api.cron.owed-notices/handler", () => ({
  index: other["owed-notices"],
}));
vi.mock("#/routes/api.cron.commissions/handler", () => ({
  index: other.commissions,
}));
vi.mock("#/routes/api.cron.nav-update/handler", () => ({
  index: other["nav-update"],
}));
vi.mock("#/routes/api.cron.savings-snapshot/handler", () => ({
  index: other["savings-snapshot"],
}));
const refresh_open_coins = vi.hoisted(() => vi.fn());
vi.mock("$/open-coins", () => ({ refresh_open_coins }));
vi.mock("$/connector/keys", () => ({
  sweep: other["connector-sweep"],
}));
const send = vi.hoisted(() => vi.fn());
const paid = vi.hoisted(() => vi.fn());
const alert_claims = vi.hoisted(() => vi.fn());
const notify = vi.hoisted(() => vi.fn());
const dead = vi.hoisted(() => vi.fn());
vi.mock("$/kit/queue", () => ({ schedule: send }));
vi.mock("$/kit/queue-cf", () => ({ queue_binding: () => ({ send: dead }) }));
vi.mock("$/pg/db", () => ({
  db: {},
  with_db_scope: (_ctx: unknown, fn: () => unknown) => fn(),
}));
vi.mock("#/routes/api.cron.grants/handler", () => ({
  index: paid,
  alert_unsettled_claims: alert_claims,
}));
vi.mock("#/routes/api.cron.grants/notif", () => ({ index: notify }));
vi.mock("#/routes/api.cron.partner-events/tick", () => ({
  partner_events_tick: vi.fn(),
}));
vi.mock("#/routes/api.q-handler.$event/handlers", () => ({
  run_handler: vi.fn(),
}));
const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));
const { run_scheduled } = await import("./scheduled");
const { run_queue } = await import("./queue");
const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() };
const at = Date.UTC(2026, 11, 31);
const slot = (job: string) =>
  job === "commissions"
    ? Date.UTC(2026, 11, 1)
    : job === "wise-returns"
      ? at + 150 * 60000
      : job === "connector-sweep"
        ? at + 180 * 60000
        : job === "nav-update"
          ? at + 360 * 60000
          : at;
const observed = [
  ["30 2 * * *", "wise-returns"],
  ["*/15 * * * *", "owed-notices"],
  ["0 0 */3 * *", "grants"],
  ["0 0 1 * *", "commissions"],
  ["0 */6 * * *", "currencies"],
  ["0 6 * * *", "nav-update"],
  ["0 0 * * *", "savings-snapshot"],
  ["0 3 * * *", "connector-sweep"],
] as const;
beforeEach(() => {
  vi.resetAllMocks();
  claim.mockResolvedValue(true);
  refresh_open_coins.mockResolvedValue(undefined);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at + 86400000);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
test("the complete deployed calendar has no direct payment trigger", () => {
  expect(Object.entries(HANDOFF)).toEqual(observed);
});
test.each(observed)("dispatches %s to %s on deployment", async (cron, job) => {
  const at = slot(job);
  await run_scheduled(cron, ctx, at);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    id: "cron-tick",
    payload: { job, at },
    dedupe: "cron." + job + "_" + at,
    delay_s: 0,
  });
});
const consume = async (job: string, attempts = 1, at = slot(job)) => {
  const m = {
    id: "local" + attempts,
    attempts,
    body: { kind: "cron-tick", payload: { job, at } },
    ack: vi.fn(),
    retry: vi.fn(),
  };
  await run_queue({ queue: "test", messages: [m] }, ctx);
  return m;
};
test("a grant notice schedules one 24-hour follow-up, with no independent payment trigger", async () => {
  notify.mockResolvedValueOnce("sent");
  expect((await consume("grants")).ack).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    id: "cron-tick",
    payload: { job: "grants-execute", at },
    delay_s: 86400,
    dedupe: "cron.grants-execute_" + at,
  });
  expect(paid).not.toHaveBeenCalled();
  paid.mockResolvedValueOnce({ statusCode: 200 });
  expect((await consume("grants-execute")).ack).toHaveBeenCalledOnce();
  expect(paid).toHaveBeenCalledOnce();
});
test("an empty grant cycle checks unsettled claims without scheduling payment", async () => {
  notify.mockResolvedValueOnce("empty");
  expect((await consume("grants")).ack).toHaveBeenCalledOnce();
  expect(alert_claims).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  expect(paid).not.toHaveBeenCalled();
  expect(dead).not.toHaveBeenCalled();
});
test("failed notice does not enqueue payment", async () => {
  notify.mockRejectedValueOnce(new Error("offline"));
  await consume("grants");
  expect(notify).toHaveBeenCalledWith({ require_delivery: true });
  expect(dead).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});
test("an interrupted payment stays parked under a new envelope id", async () => {
  paid.mockResolvedValueOnce({ statusCode: 500 });
  claim.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await consume("grants-execute");
  await consume("grants-execute", 2);
  expect(claim.mock.calls[0]?.[0]).toBe("tick:grants-execute:" + at);
  expect(claim.mock.calls[1]).toEqual(claim.mock.calls[0]);
  expect(dead).toHaveBeenCalledTimes(2);
  expect(paid).toHaveBeenCalledOnce();
});
test("an early delivery cannot start payment", async () => {
  vi.setSystemTime(at + 86399999);
  await consume("grants-execute");
  expect(dead).toHaveBeenCalledOnce();
  expect(claim).not.toHaveBeenCalled();
  expect(paid).not.toHaveBeenCalled();
});
test("transient pre-start failure is safe to retry", async () => {
  claim.mockRejectedValueOnce(new Error("database unavailable"));
  expect((await consume("grants-execute")).retry).toHaveBeenCalledOnce();
  expect(paid).not.toHaveBeenCalled();
  paid.mockResolvedValueOnce({ statusCode: 200 });
  await consume("grants-execute", 2);
  expect(paid).toHaveBeenCalledOnce();
});
test("records a failed run, retries three times and then parks it", async () => {
  refresh.mockRejectedValue(new Error("upstream down"));
  for (const n of [1, 2, 3]) {
    const m = await consume("currencies", n);
    expect(m.retry).toHaveBeenCalledOnce();
    expect(m.ack).not.toHaveBeenCalled();
  }
  const m = await consume("currencies", 4);
  expect(dead).toHaveBeenCalledOnce();
  expect(m.ack).toHaveBeenCalledOnce();
  expect(m.retry).not.toHaveBeenCalled();
});
test("the quarter-hour run saves the coins nowpayments takes, then queues the notices", async () => {
  const m = await consume("owed-notices");
  expect(refresh_open_coins).toHaveBeenCalledOnce();
  expect(other["owed-notices"]).toHaveBeenCalledOnce();
  expect(m.ack).toHaveBeenCalledOnce();
  expect(report_error).not.toHaveBeenCalled();
});
test("a failed coin read is reported and the notices still go out, once", async () => {
  const down = new Error("nowpayments is down");
  refresh_open_coins.mockRejectedValueOnce(down);
  const m = await consume("owed-notices");
  expect(report_error).toHaveBeenCalledExactlyOnceWith(down, {
    where: "open coins",
  });
  expect(other["owed-notices"]).toHaveBeenCalledOnce();
  expect(m.ack).toHaveBeenCalledOnce();
  expect(m.retry).not.toHaveBeenCalled();
});
test("does not run an unknown job", async () => {
  const m = await consume("other");
  expect(m.ack).toHaveBeenCalledOnce();
  expect(m.retry).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(paid).not.toHaveBeenCalled();
});
test.each(Object.keys(other) as (keyof typeof other)[])(
  "dispatches only the intended handler for %s",
  async (job) => {
    expect((await consume(job)).ack).toHaveBeenCalledOnce();
    for (const [key, handler] of Object.entries(other))
      expect(handler).toHaveBeenCalledTimes(key === job ? 1 : 0);
    expect(dead).not.toHaveBeenCalled();
    expect(paid).not.toHaveBeenCalled();
  }
);
test("the second concurrent envelope cannot start another payment", async () => {
  const keys = new Set<string>();
  claim.mockImplementation(async (key: string) => {
    if (keys.has(key)) return false;
    keys.add(key);
    return true;
  });
  paid.mockResolvedValue({ statusCode: 200 });
  await Promise.all([consume("grants-execute", 2), consume("grants-execute")]);
  expect(paid).toHaveBeenCalledOnce();
  expect(dead).toHaveBeenCalledOnce();
});
test.each(observed)(
  "rejects an off-calendar %s message for %s",
  async (_cron, job) => {
    await consume(job, 1, slot(job) + 60000);
    expect(dead).toHaveBeenCalledOnce();
    expect(claim).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  }
);
test("a different grant day cannot create an additional payment", async () => {
  await consume("grants-execute", 1, at - 86400000);
  expect(dead).toHaveBeenCalledOnce();
  expect(paid).not.toHaveBeenCalled();
});
test("a poll retry keeps its original key and the next quarter-hour gets a new key", async () => {
  const cron = "*/15 * * * *";
  send.mockRejectedValueOnce(new Error("busy"));
  await expect(run_scheduled(cron, ctx, at)).rejects.toThrow("busy");
  await run_scheduled(cron, ctx, at);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  await run_scheduled(cron, ctx, at + 900000);
  expect(send.mock.calls[2]?.[0].dedupe).not.toBe(
    send.mock.calls[0]?.[0].dedupe
  );
});
test("a poll that exhausted retries never repeats when parking it fails", async () => {
  other["owed-notices"].mockRejectedValue(new Error("offline"));
  dead.mockRejectedValueOnce(new Error("busy"));
  for (const n of [1, 2, 3, 4])
    expect((await consume("owed-notices", n)).retry).toHaveBeenCalledOnce();
  expect((await consume("owed-notices", 5)).ack).toHaveBeenCalledOnce();
  expect(other["owed-notices"]).toHaveBeenCalledTimes(4);
  expect(dead).toHaveBeenCalledTimes(2);
});

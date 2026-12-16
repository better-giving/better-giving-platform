import { CronExpressionParser } from "cron-parser";
import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { GRANTS_CRON } from "../lib/constants/grants";
import { HANDOFF, PARTNER_CRON } from "./cron-plan";
import { run_scheduled } from "./scheduled";

const schedule = vi.hoisted(() => vi.fn());
const partner_events_tick = vi.hoisted(() => vi.fn());
const scope = vi.hoisted(() =>
  vi.fn(async (_ctx: unknown, fn: () => Promise<void>) => fn())
);
vi.mock("$/kit/queue", () => ({ schedule }));
vi.mock("$/pg/db", () => ({ with_db_scope: scope }));
vi.mock("#/routes/api.cron.partner-events/tick", () => ({
  partner_events_tick,
}));
const ctx = { waitUntil: vi.fn() };
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("STAGE", "production");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2029, 0, 3));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
test("missing time cannot become a new run on redelivery", async () => {
  await expect(run_scheduled(GRANTS_CRON, ctx)).rejects.toThrow(
    /missing scheduled time/
  );
  expect(scope).not.toHaveBeenCalled();
});
test.each([
  "0 0 2,5,8,11,14,17,20,23,26,29 * *",
  "0 0 1 1,2,3,4,6,8,9,11 *",
  "1 2 3 4 5",
  PARTNER_CRON,
])("no production job for obsolete or unknown trigger %s", async (cron) => {
  await expect(run_scheduled(cron, ctx, Date.now())).rejects.toThrow(/no job/);
  expect(scope).not.toHaveBeenCalled();
  expect(schedule).not.toHaveBeenCalled();
});
test("producer failure reaches the scheduler", async () => {
  schedule.mockRejectedValueOnce(new Error("queue unavailable"));
  await expect(
    run_scheduled(GRANTS_CRON, ctx, Date.UTC(2029, 0, 1))
  ).rejects.toThrow(/queue unavailable/);
  expect(scope).toHaveBeenCalledWith(ctx, expect.any(Function));
});
test("staging partner errors reach the scheduler", async () => {
  vi.stubEnv("STAGE", "staging");
  partner_events_tick.mockResolvedValueOnce(false);
  await expect(run_scheduled(PARTNER_CRON, ctx)).rejects.toThrow(
    /a pass failed/
  );
});
test("each grant day including year and leap boundaries uses one stable notice key", async () => {
  expect(HANDOFF[GRANTS_CRON]).toBe("grants");
  const it = CronExpressionParser.parse(GRANTS_CRON, {
    currentDate: new Date(Date.UTC(2026, 11, 31) - 1),
    tz: "UTC",
  });
  const days = new Set<number>();
  for (
    let at = it.next().toDate().getTime();
    at < Date.UTC(2029, 0, 1);
    at = it.next().toDate().getTime()
  ) {
    days.add(at);
    await run_scheduled(GRANTS_CRON, ctx, at);
    await run_scheduled(GRANTS_CRON, ctx, at + 59999);
    expect(schedule.mock.calls.at(-1)).toEqual(schedule.mock.calls.at(-2));
    expect(schedule).toHaveBeenLastCalledWith({
      id: "cron-tick",
      payload: { job: "grants", at },
      dedupe: "cron.grants_" + at,
      delay_s: 0,
    });
  }
  for (
    let at = Date.UTC(2026, 11, 31);
    at < Date.UTC(2029, 0, 1);
    at += 86400000
  )
    expect(days.has(at)).toBe((new Date(at).getUTCDate() - 1) % 3 === 0);
});

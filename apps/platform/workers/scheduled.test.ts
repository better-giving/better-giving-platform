import { CronExpressionParser } from "cron-parser";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { GRANTS_CRON, GRANTS_EXEC_DELAY_DAYS } from "../lib/constants/grants";

const grants_execute = vi.hoisted(() => vi.fn());
const partner_events_tick = vi.hoisted(() => vi.fn());
const in_scope = vi.hoisted(() => ({ open: false }));
const with_db_scope = vi.hoisted(() =>
  vi.fn(async (_ctx: unknown, fn: () => Promise<unknown>) => {
    in_scope.open = true;
    try {
      return await fn();
    } finally {
      in_scope.open = false;
    }
  })
);
vi.mock("#/routes/api.cron.grants/handler", () => ({ index: grants_execute }));
vi.mock("#/routes/api.cron.partner-events/tick", () => ({
  partner_events_tick,
}));
vi.mock("$/pg/db", () => ({ with_db_scope }));

const { run_scheduled, SCHEDULE } = await import("./scheduled");

const ctx = { waitUntil: vi.fn() };
const cron_of = (job: string) =>
  Object.entries(SCHEDULE).find(([, j]) => j === job)?.[0] as string;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  grants_execute.mockImplementation(async () => {
    expect(in_scope.open).toBe(true);
    return { statusCode: 200, body: "Done processing grants" };
  });
  partner_events_tick.mockImplementation(async () => {
    expect(in_scope.open).toBe(true);
    return true;
  });
});

describe("run_scheduled", () => {
  test("a cron runs its job's handler inside a db scope of its own, when CRON_JOBS names it", async () => {
    await run_scheduled(
      cron_of("grants-execute"),
      ctx,
      "partner-events, grants-execute"
    );
    expect(grants_execute).toHaveBeenCalledOnce();
    expect(with_db_scope).toHaveBeenCalledWith(ctx, expect.any(Function));
    expect(partner_events_tick).not.toHaveBeenCalled();

    await run_scheduled(cron_of("partner-events"), ctx, "partner-events");
    expect(partner_events_tick).toHaveBeenCalledOnce();
  });

  test("a job CRON_JOBS does not name is skipped, opening nothing", async () => {
    for (const enabled of [undefined, "", "partner-events"]) {
      await run_scheduled(cron_of("grants-execute"), ctx, enabled);
    }
    expect(grants_execute).not.toHaveBeenCalled();
    expect(with_db_scope).not.toHaveBeenCalled();
  });

  test("a failed run throws, so the cron event records the failure", async () => {
    grants_execute.mockResolvedValueOnce({
      statusCode: 500,
      body: "Something went wrong",
    });
    await expect(
      run_scheduled(cron_of("grants-execute"), ctx, "grants-execute")
    ).rejects.toThrow("Something went wrong");

    partner_events_tick.mockResolvedValueOnce(false);
    await expect(
      run_scheduled(cron_of("partner-events"), ctx, "partner-events")
    ).rejects.toThrow("a pass failed");
  });

  test("a cron no job runs on throws", async () => {
    await expect(
      run_scheduled("1 2 3 4 5", ctx, "grants-execute")
    ).rejects.toThrow(/no job/);
  });
});

test("every grants notice's execution day has a grants-execute cron, and no other day does", () => {
  const day = 24 * 60 * 60 * 1000;
  for (const year of [2027, 2028]) {
    const start = Date.UTC(year, 0, 1);
    const end = Date.UTC(year + 1, 0, 1);
    const key = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const days = (expr: string, from: number, to: number) => {
      const out: string[] = [];
      const it = CronExpressionParser.parse(expr, {
        currentDate: new Date(from - 1),
        tz: "UTC",
      });
      for (
        let d = it.next().toDate();
        d.getTime() < to;
        d = it.next().toDate()
      ) {
        out.push(key(d.getTime()));
      }
      return out;
    };
    // the notice's day plus the delay; a notice late in December lands in
    // the next year, which the window below keeps
    const expected = new Set(
      days(GRANTS_CRON, start - day, end).map((n) =>
        key(Date.parse(n) + GRANTS_EXEC_DELAY_DAYS * day)
      )
    );
    const actual = new Set(
      Object.entries(SCHEDULE)
        .filter(([, job]) => job === "grants-execute")
        .flatMap(([cron]) => days(cron, start, end))
    );
    const inside = (s: string) => Date.parse(s) >= start && Date.parse(s) < end;
    const want = [...expected].filter(inside);
    expect(want.filter((d) => !actual.has(d))).toEqual([]);
    // the one extra day: March 1st in a leap year. February 28th's notice is
    // then executed on the 29th, so the March cron has no notice of its own
    const extra = [...actual].filter((d) => !expected.has(d));
    expect(extra).toEqual(year === 2028 ? ["2028-03-01"] : []);
  }
});

// the loaded config, as cloudflare-config.test.ts loads it (same ./app.ts
// mock): a commented-out trigger is not in it
test("the loaded cloudflare config's crons are exactly the scheduled jobs' crons", async () => {
  vi.resetModules();
  vi.doMock("./app.ts", () => ({ default: {} }));
  vi.stubEnv("CF_PREVIEW", "");
  vi.stubEnv("CLOUDFLARE_ENV", "production");
  try {
    const mod = (await import("../cloudflare.config.ts")) as unknown as {
      default: (ctx: { isPreview: boolean }) => {
        worker: { triggers?: { type?: string; schedule?: string }[] };
      };
    };
    const config = mod.default({ isPreview: false });
    const crons = (config.worker.triggers ?? [])
      .filter((t) => t.type === "scheduled")
      .map((t) => t.schedule);
    expect(crons.length).toBeGreaterThan(0);
    expect([...crons].sort()).toEqual(Object.keys(SCHEDULE).sort());
  } finally {
    vi.unstubAllEnvs();
    vi.doUnmock("./app.ts");
  }
});

// the jobs a stage runs are its CRON_JOBS text var: staging runs all of them,
// production none until its cutover
test("staging's CRON_JOBS names every job in SCHEDULE, and production sets none", async () => {
  const jobs = [...new Set(Object.values(SCHEDULE))].sort();
  const cron_jobs = async (stage: string) => {
    vi.resetModules();
    vi.doMock("./app.ts", () => ({ default: {} }));
    vi.stubEnv("CF_PREVIEW", "");
    vi.stubEnv("CLOUDFLARE_ENV", stage);
    try {
      const mod = (await import("../cloudflare.config.ts")) as unknown as {
        default: (ctx: { isPreview: boolean }) => {
          worker: { env: Record<string, { type: string; value?: string }> };
        };
      };
      return mod.default({ isPreview: false }).worker.env.CRON_JOBS?.value;
    } finally {
      vi.unstubAllEnvs();
      vi.doUnmock("./app.ts");
    }
  };

  expect(
    (await cron_jobs("staging"))
      ?.split(",")
      .map((j) => j.trim())
      .sort()
  ).toEqual(jobs);
  expect(await cron_jobs("production")).toBeUndefined();
});

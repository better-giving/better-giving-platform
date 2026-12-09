import { beforeEach, describe, expect, test, vi } from "vitest";

// what the cloudflare build does to every server import of the react-router sdk
// (WORKERS_SWAPS in plugins/workers-swaps.ts)
vi.mock("@sentry/react-router", () => import("./sentry.workers"));
const capture_exception = vi.fn();
vi.mock("@sentry/cloudflare", async (orig) => ({
  ...(await orig<typeof import("@sentry/cloudflare")>()),
  captureException: (...args: unknown[]) => capture_exception(...args),
}));

const { report_error, report_degraded } = await import("./report");
const sdk = await import("./sentry.workers");

describe("server errors on the cloudflare target", () => {
  beforeEach(() => {
    capture_exception.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  test("report_error reaches @sentry/cloudflare's captureException, tagged a bug", () => {
    const err = new Error("boom");
    report_error(err, { where: "test" });
    expect(capture_exception).toHaveBeenCalledWith(err, {
      level: "error",
      tags: { report: "bug" },
      extra: { where: "test" },
    });
  });

  test("report_degraded reaches it at warning level", () => {
    report_degraded(new Error("provider down"));
    expect(capture_exception.mock.calls[0][1]).toMatchObject({
      level: "warning",
      tags: { report: "degraded" },
    });
  });

  test("the integration entry.server passes is @sentry/cloudflare's", async () => {
    const cf = await import("@sentry/cloudflare");
    expect(sdk.requestDataIntegration).toBe(cf.requestDataIntegration);
  });
});

describe("withSentry's options", () => {
  test("stay disabled until init runs, so the SENTRY_DSN var alone never turns reporting on", () => {
    expect(sdk.sentry_options()).toEqual({ enabled: false });
  });

  test("are what init was given, under the deploy's release", () => {
    vi.stubEnv("RELEASE", " 0123abc ");
    const options = { dsn: "https://k@bugsink.example/1", environment: "x" };
    sdk.init(options);
    expect(sdk.sentry_options()).toEqual({ ...options, release: "0123abc" });
    vi.unstubAllEnvs();
  });
});

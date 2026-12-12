import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const close = vi.hoisted(() => vi.fn(async () => {}));
const handled = vi.hoisted(() => ({
  context: undefined as unknown,
  body: "page" as string,
}));
const grants_execute = vi.hoisted(() => vi.fn());
const partner_events_tick = vi.hoisted(() => vi.fn());

// the entry's four collaborators, with the real db scope between them: the
// point is what the entry hands each one
vi.mock("@sentry/cloudflare", () => ({
  withSentry: (_opts: unknown, handler: unknown) => handler,
}));
vi.mock("virtual:react-router/server-build", () => ({}));
vi.mock("react-router", async (original) => ({
  ...(await original<typeof import("react-router")>()),
  createRequestHandler: () => async (_req: Request, context: unknown) => {
    handled.context = context;
    return new Response(handled.body);
  },
}));
vi.mock("#/errors/sentry.server", () => ({ sentry_options: () => ({}) }));
vi.mock("$/pg/db", async () => {
  const { create_db_scope } = await import("$/pg/db-scope");
  return { ...create_db_scope(() => ({ db: {}, close })) };
});
vi.mock("#/routes/api.cron.grants/handler", () => ({ index: grants_execute }));
vi.mock("#/routes/api.cron.partner-events/tick", () => ({
  partner_events_tick,
}));
// the consumer's own graph (every queue handler) is not what is under test
const run_queue = vi.hoisted(() => vi.fn());
vi.mock("./queue", () => ({ run_queue }));

const { cloudflare_context } = await import("$/cloudflare");
const { SCHEDULE } = await import("./scheduled");
const worker = (await import("./app")).default;

const cron_of = (job: string) =>
  Object.entries(SCHEDULE).find(([, j]) => j === job)?.[0] as string;

const make_ctx = () => {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: {
      waitUntil: vi.fn((p: Promise<unknown>) => pending.push(p)),
      passThroughOnException: vi.fn(),
    },
    settled: () => Promise.all(pending),
  };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  grants_execute.mockResolvedValue({ statusCode: 200, body: "ok" });
  partner_events_tick.mockResolvedValue(true);
});
afterEach(() => vi.unstubAllEnvs());

describe("worker entry fetch", () => {
  test("the worker's env and ctx reach the router context", async () => {
    const { ctx } = make_ctx();
    const env = { EMAIL: {} };
    await worker.fetch(new Request("https://x.test/"), env as never, ctx);
    const context = handled.context as { get: (k: unknown) => unknown };
    expect(context.get(cloudflare_context)).toEqual({ env, ctx });
  });

  test("a request over a rate limit is answered before the route handler runs", async () => {
    handled.context = undefined;
    const { ctx } = make_ctx();
    const env = {
      RATE_LIMIT_10_60: { limit: async () => ({ success: false }) },
    };
    const res = await worker.fetch(
      new Request("https://x.test/login", {
        method: "POST",
        headers: { "cf-connecting-ip": "203.0.113.7" },
      }),
      env as never,
      ctx
    );
    expect(res.status).toBe(429);
    expect(handled.context).toBeUndefined();
    expect(ctx.waitUntil).not.toHaveBeenCalled();
  });

  test("a request under its limit reaches the route handler", async () => {
    handled.context = undefined;
    const { ctx } = make_ctx();
    const keys: string[] = [];
    const env = {
      RATE_LIMIT_10_60: {
        limit: async ({ key }: { key: string }) => {
          keys.push(key);
          return { success: true };
        },
      },
    };
    const res = await worker.fetch(
      new Request("https://x.test/login", {
        method: "POST",
        headers: { "cf-connecting-ip": "203.0.113.7" },
      }),
      env as never,
      ctx
    );
    expect(keys).toEqual(["5:203.0.113.7"]);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("page");
    const context = handled.context as { get: (k: unknown) => unknown };
    expect(context.get(cloudflare_context)).toEqual({ env, ctx });
  });

  test("the request's pool closes through waitUntil only once the body is sent", async () => {
    const { ctx, settled } = make_ctx();
    const res = await worker.fetch(
      new Request("https://x.test/"),
      {} as never,
      ctx
    );
    expect(ctx.waitUntil).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect(await res.text()).toBe("page");
    await settled();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("worker entry queue", () => {
  test("hands the batch and the ctx to the consumer", async () => {
    const { ctx } = make_ctx();
    const batch = { queue: "q", messages: [] };

    await worker.queue(batch, {} as never, ctx);

    expect(run_queue).toHaveBeenCalledWith(batch, ctx);
  });
});

describe("worker entry scheduled", () => {
  test("runs only the jobs CRON_JOBS names, each in its own pool", async () => {
    vi.stubEnv("CRON_JOBS", "partner-events");
    const grants = make_ctx();
    await worker.scheduled(
      { cron: cron_of("grants-execute") },
      {} as never,
      grants.ctx
    );
    expect(grants_execute).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();

    const events = make_ctx();
    await worker.scheduled(
      { cron: cron_of("partner-events") },
      {} as never,
      events.ctx
    );
    await events.settled();
    expect(partner_events_tick).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test("with CRON_JOBS empty nothing runs", async () => {
    vi.stubEnv("CRON_JOBS", "");
    for (const cron of Object.keys(SCHEDULE)) {
      await worker.scheduled({ cron }, {} as never, make_ctx().ctx);
    }
    expect(grants_execute).not.toHaveBeenCalled();
    expect(partner_events_tick).not.toHaveBeenCalled();
  });
});

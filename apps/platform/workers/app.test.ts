import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import core from "../../../packages/core/package.json";

const close = vi.hoisted(() => vi.fn(async () => {}));
const handled = vi.hoisted(() => ({
  context: undefined as unknown,
  body: "page" as string,
  on_request: null as
    | ((req: Request, context: unknown) => Promise<Response>)
    | null,
}));
const grants_execute = vi.hoisted(() => vi.fn());
const partner_events_tick = vi.hoisted(() => vi.fn());

const loaded = vi.hoisted(() => new Set<string>());
// what was loaded each time the sdk read its options
const loaded_at_options = vi.hoisted((): string[][] => []);
type IFetch = (request: Request, env: unknown, ctx: unknown) => unknown;
// as the sdk does, reads the options on each call, before the handler runs
const with_sentry = vi.hoisted(() =>
  vi.fn((options: (env: unknown) => unknown, handler: { fetch: IFetch }) => ({
    ...handler,
    fetch: (...args: Parameters<IFetch>) => {
      options(args[1]);
      return handler.fetch(...args);
    },
  }))
);
// the entry's collaborators, with the real db scope between them: the
// point is what the entry hands each one
vi.mock("@sentry/cloudflare", () => ({
  withSentry: with_sentry,
}));
vi.mock("virtual:react-router/server-build", () => {
  loaded.add("server build");
  return {};
});
vi.mock("react-router", async (original) => ({
  ...(await original<typeof import("react-router")>()),
  createRequestHandler: () => async (req: Request, context: unknown) => {
    handled.context = context;
    if (handled.on_request) return handled.on_request(req, context);
    return new Response(handled.body);
  },
}));
vi.mock("$/errors/sentry", () => ({
  sentry_options: () => {
    loaded_at_options.push([...loaded]);
    return {};
  },
}));
vi.mock("$/pg/db", async () => {
  const { create_db_scope } = await import("$/pg/db-scope");
  return { ...create_db_scope(() => ({ db: {}, close })) };
});
vi.mock("#/routes/api.cron.grants/handler", () => ({ index: grants_execute }));
vi.mock("#/routes/api.cron.partner-events/tick", () => {
  loaded.add("partner sweep");
  return { partner_events_tick };
});
// the consumer's own graph (every queue handler) is not what is under test
const run_queue = vi.hoisted(() => vi.fn());
vi.mock("./queue", () => {
  loaded.add("queue");
  return { run_queue };
});

vi.mock("$/env-site", () => {
  loaded.add("site secrets");
  return {};
});

const { cloudflare_context } = await import("./cloudflare-context");
const submit_tick = vi.hoisted(() => vi.fn());
vi.mock("./cron-tick", () => ({ submit_tick }));
const { default: worker } = await import("./app");
const loaded_at_startup = [...loaded];

test("worker startup checks the site's secrets and leaves the pages and background jobs unloaded", () => {
  expect(loaded_at_startup).toEqual(["site secrets"]);
});

// vitest runs the import either way. a build drops one that binds nothing
// unless its package says the file has side effects
test("a build keeps the startup check of the site's secrets", () => {
  expect(core.sideEffects).toContain("./.server/env-site.ts");
});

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
  handled.on_request = null;
  vi.spyOn(console, "info").mockImplementation(() => {});
  grants_execute.mockResolvedValue({ statusCode: 200, body: "ok" });
  partner_events_tick.mockResolvedValue(true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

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
    expect(res.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin"
    );
    expect(res.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()"
    );
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'self'"
    );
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

  test("caches anonymous GET responses with public s-maxage in caches.default and bypasses on session cookie", async () => {
    const stored = new Map<string, Response>();
    vi.stubGlobal("caches", {
      default: {
        match: vi.fn(async (req: Request) => stored.get(req.url)?.clone()),
        put: vi.fn(async (req: Request, res: Response) => {
          const body = await res.arrayBuffer();
          stored.set(
            req.url,
            new Response(body, { status: res.status, headers: res.headers })
          );
        }),
      },
    });

    let renders = 0;
    handled.on_request = async () =>
      new Response(`public-page-${++renders}`, {
        status: 200,
        headers: {
          "cache-control": "public, s-maxage=60, stale-while-revalidate=300",
        },
      });

    const first = make_ctx();
    const res1 = await worker.fetch(
      new Request("https://x.test/marketplace"),
      {} as never,
      first.ctx
    );
    expect(await res1.text()).toBe("public-page-1");
    expect(res1.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin"
    );
    expect(res1.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()"
    );
    expect(res1.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res1.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'self'"
    );
    await first.settled();
    expect(close).toHaveBeenCalledTimes(1);
    const cached_entry = stored.get("https://x.test/marketplace");
    expect(cached_entry?.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin"
    );
    expect(cached_entry?.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()"
    );
    expect(cached_entry?.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(cached_entry?.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'self'"
    );

    handled.context = undefined;
    const second = make_ctx();
    const res2 = await worker.fetch(
      new Request("https://x.test/marketplace"),
      {} as never,
      second.ctx
    );
    expect(await res2.text()).toBe("public-page-1");
    expect(res2.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin"
    );
    expect(res2.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()"
    );
    expect(res2.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res2.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'self'"
    );
    await second.settled();
    expect(handled.context).toBeUndefined();
    expect(second.ctx.waitUntil).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
    expect(renders).toBe(1);

    const authed = make_ctx();
    const res3 = await worker.fetch(
      new Request("https://x.test/marketplace", {
        headers: { cookie: "__Secure-better-auth.session_token=tok" },
      }),
      {} as never,
      authed.ctx
    );
    expect(await res3.text()).toBe("public-page-2");
    await authed.settled();
    expect(renders).toBe(2);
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

  test("forwards the request path to security headers so embed routes stay frameable", async () => {
    const { ctx, settled } = make_ctx();
    const res = await worker.fetch(
      new Request("https://x.test/forms/abc"),
      {} as never,
      ctx
    );
    expect(res.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin"
    );
    expect(res.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()"
    );
    expect(res.headers.has("x-frame-options")).toBe(false);
    expect(res.headers.has("content-security-policy")).toBe(false);
    await res.text();
    await settled();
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
  test("the grant cron forwards the original tick, never a direct payment", async () => {
    const { ctx, settled } = make_ctx();
    const scheduledTime = Date.UTC(2026, 11, 16);
    await worker.scheduled(
      { cron: "0 0 */3 * *", scheduledTime },
      {} as never,
      ctx
    );
    await settled();
    expect(submit_tick).toHaveBeenCalledExactlyOnceWith(
      "grants",
      scheduledTime
    );
    expect(grants_execute).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });
  test("the staging partner trigger runs one reconciliation", async () => {
    const { ctx, settled } = make_ctx();
    await worker.scheduled(
      { cron: "1,11,21,31,41,51 * * * *" },
      {} as never,
      ctx
    );
    await settled();
    expect(partner_events_tick).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });
});

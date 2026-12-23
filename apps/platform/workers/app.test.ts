import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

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
// what the partner api was called with, and what it answers
const partner_fetch = vi.hoisted(() =>
  vi.fn(
    async (_request: Request, _context: { npo_id?: number }) =>
      new Response("partner")
  )
);
vi.mock("$/partner-api/app", () => {
  loaded.add("partner api");
  return { partner_api: { fetch: partner_fetch } };
});
vi.mock("react-router", async (original) => ({
  ...(await original<typeof import("react-router")>()),
  createRequestHandler: () => async (req: Request, context: unknown) => {
    handled.context = context;
    if (handled.on_request) return handled.on_request(req, context);
    return new Response(handled.body);
  },
}));
vi.mock("#/errors/sentry.server", () => ({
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

const { cloudflare_context } = await import("$/cloudflare-context");
const submit_tick = vi.hoisted(() => vi.fn());
vi.mock("./cron-tick", () => ({ submit_tick }));
const app_mod = await import("./app");
const worker = app_mod.default;
const { PartnerInternal } = app_mod;
const loaded_at_startup = [...loaded];

test("worker startup leaves the pages, the partner api and background jobs unloaded", () => {
  expect(loaded_at_startup).toEqual([]);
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
  partner_fetch.mockImplementation(async () => new Response("partner"));
  handled.on_request = null;
  vi.spyOn(console, "info").mockImplementation(() => {});
  grants_execute.mockResolvedValue({ statusCode: 200, body: "ok" });
  partner_events_tick.mockResolvedValue(true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// first in the file to call the worker: a module stays loaded once a test
// has loaded it
test("a partner call loads the partner api, before error reporting starts, and not the pages", async () => {
  const url = "https://x.test/api/partner/v1/readiness";
  await new PartnerInternal(make_ctx().ctx, {} as never).fetchForNpo(
    42,
    new Request(url)
  );
  await worker.fetch(new Request(url), {} as never, make_ctx().ctx);

  expect(partner_fetch).toHaveBeenCalledTimes(2);
  expect(loaded_at_options[0]).toEqual(["partner api"]);
  expect([...loaded]).toEqual(["partner api"]);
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

describe("a public partner call", () => {
  const call = (path: string, headers: Record<string, string> = {}) => {
    const { ctx, settled } = make_ctx();
    const request = new Request(`https://x.test${path}`, { headers });
    return {
      request,
      settled,
      answer: worker.fetch(request, {} as never, ctx),
    };
  };

  test("is never signed in by the worker, whatever it sends", async () => {
    const { request, answer } = call(
      "/api/partner/v1/balance?npo_id=42&npoId=42",
      { npo_id: "42", "x-npo-id": "42", "x-partner-npo-id": "42" }
    );
    await answer;
    expect(partner_fetch).toHaveBeenCalledExactlyOnceWith(request, {
      npo_id: undefined,
    });
  });

  test("answers with the security headers, on a pool closed once the body is sent", async () => {
    const { answer, settled } = call("/api/partner/v1/balance");
    const res = await answer;
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin"
    );
    expect(close).not.toHaveBeenCalled();
    expect(await res.text()).toBe("partner");
    await settled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  test.each(["/api/partner/v1", "/api/partner/v2/balance", "/api/npos"])(
    "%s, outside the partner prefix, reaches the router",
    async (path) => {
      expect(await (await call(path).answer).text()).toBe("page");
      expect(partner_fetch).not.toHaveBeenCalled();
    }
  );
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

describe("PartnerInternal entrypoint", () => {
  test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid npoId %s with 403 before routing",
    async (bad) => {
      const { ctx } = make_ctx();
      const entry = new PartnerInternal(ctx, {} as never);

      const res = await entry.fetchForNpo(
        bad,
        new Request("https://partner.internal/api/partner/v1/balance")
      );

      expect(res.status).toBe(403);
      expect(partner_fetch).not.toHaveBeenCalled();
      expect(ctx.waitUntil).not.toHaveBeenCalled();
    }
  );

  test.each([
    "https://partner.internal/",
    "https://partner.internal/login",
    "https://partner.internal/api/partner/v1",
    "https://partner.internal/api/partner/v2/balance",
    "https://partner.internal/api/partner/v1/../login",
    "https://partner.internal/api/partner/v1/balance.data",
  ])("rejects non-partner path %s with 404 before routing", async (url) => {
    const { ctx } = make_ctx();
    const entry = new PartnerInternal(ctx, {} as never);

    const res = await entry.fetchForNpo(42, new Request(url));

    expect(res.status).toBe(404);
    expect(partner_fetch).not.toHaveBeenCalled();
    expect(ctx.waitUntil).not.toHaveBeenCalled();
  });

  test("dispatches /api/partner/v1/* inside db scope with the trusted npoId", async () => {
    const { ctx, settled } = make_ctx();
    const entry = new PartnerInternal(ctx, {} as never);
    const request = new Request(
      "https://partner.internal/api/partner/v1/readiness"
    );

    const res = await entry.fetchForNpo(42, request);

    expect(partner_fetch).toHaveBeenCalledExactlyOnceWith(request, {
      npo_id: 42,
    });
    expect(res.status).toBe(200);
    expect(close).not.toHaveBeenCalled();
    expect(await res.text()).toBe("partner");
    expect(res.headers.has("x-frame-options")).toBe(false);
    expect(res.headers.has("referrer-policy")).toBe(false);
    await settled();
    expect(close).toHaveBeenCalledTimes(1);
    expect(with_sentry).not.toHaveBeenCalled();
  });

  test("isolates npoId across concurrent fetchForNpo calls without reinstalling Sentry", async () => {
    const seen: Record<string, unknown> = {};
    let release_first!: () => void;
    const first_gate = new Promise<void>((r) => {
      release_first = r;
    });
    partner_fetch.mockImplementation(async (req, context) => {
      const tag = new URL(req.url).searchParams.get("tag")!;
      if (tag === "a") await first_gate;
      seen[tag] = context.npo_id;
      return new Response(String(seen[tag]));
    });

    const { ctx: ctx_a, settled: settled_a } = make_ctx();
    const { ctx: ctx_b, settled: settled_b } = make_ctx();
    const entry_a = new PartnerInternal(ctx_a, {} as never);
    const entry_b = new PartnerInternal(ctx_b, {} as never);

    const p_a = entry_a.fetchForNpo(
      101,
      new Request("https://partner.internal/api/partner/v1/balance?tag=a")
    );
    const p_b = entry_b.fetchForNpo(
      202,
      new Request("https://partner.internal/api/partner/v1/balance?tag=b")
    );
    const res_b = await p_b;
    release_first();
    const res_a = await p_a;

    expect(await res_a.text()).toBe("101");
    expect(await res_b.text()).toBe("202");
    await Promise.all([settled_a(), settled_b()]);
    expect(seen).toEqual({ a: 101, b: 202 });
    expect(with_sentry).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, test, vi } from "vitest";

const close = vi.hoisted(() => vi.fn(async () => {}));
type IFetch = (request: Request, env: unknown, ctx: unknown) => unknown;
// whether the partner api had loaded each time the sdk read its options
const loaded_at_options = vi.hoisted((): boolean[] => []);
const loaded = vi.hoisted(() => ({ partner_api: false }));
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
// what the partner api was called with, and what it answers
const partner_fetch = vi.hoisted(() =>
  vi.fn(
    async (_request: Request, _context: { npo_id?: number }) =>
      new Response("partner")
  )
);
vi.mock("../src/app", () => {
  loaded.partner_api = true;
  return {
    PARTNER_BASE_PATH: "/api/partner/v1",
    partner_api: { fetch: partner_fetch },
  };
});
vi.mock("$/errors/sentry", () => ({
  sentry_options: () => {
    loaded_at_options.push(loaded.partner_api);
    return {};
  },
}));
vi.mock("$/pg/db", async () => {
  const { create_db_scope } = await import("$/pg/db-scope");
  return { ...create_db_scope(() => ({ db: {}, close })) };
});

const { default: worker, PartnerInternal } = await import("./app");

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
  loaded_at_options.length = 0;
  partner_fetch.mockImplementation(async () => new Response("partner"));
});

// src/app.ts sets what `sentry_options` returns as it loads: read any earlier, a
// new copy's first call reports no errors
test("error reporting reads its options on every call, after the partner api has loaded", async () => {
  const url = "https://x.test/api/partner/v1/readiness";
  await new PartnerInternal(make_ctx().ctx, {} as never).fetchForNpo(
    42,
    new Request(url)
  );
  await worker.fetch(new Request(url), {} as never, make_ctx().ctx);

  expect(partner_fetch).toHaveBeenCalledTimes(2);
  expect(loaded_at_options).toEqual([true, true]);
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

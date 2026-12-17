import { afterEach, describe, expect, test, vi } from "vitest";
import {
  cache_key_for,
  can_cache_response,
  type IWorkerCache,
  should_bypass_request,
  with_worker_cache,
} from "./cache";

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

const make_memory_cache = () => {
  const entries = new Map<
    string,
    { response: Response; vary: [string, string | null][] }
  >();
  const cache: IWorkerCache = {
    match: vi.fn(async (req: Request) => {
      const entry = entries.get(req.url);
      if (!entry) return undefined;
      for (const [header, stored] of entry.vary) {
        if (req.headers.get(header) !== stored) return undefined;
      }
      return entry.response.clone();
    }),
    put: vi.fn(async (req: Request, res: Response) => {
      // Simulate workerd reading the cloned body into cache storage and
      // tracking Vary headers against the key Request.
      const body = await res.arrayBuffer();
      const vary = (res.headers.get("vary") ?? "")
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean)
        .map((h): [string, string | null] => [h, req.headers.get(h)]);
      entries.set(req.url, {
        response: new Response(body, {
          status: res.status,
          headers: res.headers,
        }),
        vary,
      });
    }),
  };
  return { cache, entries };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("worker cache: miss -> store -> hit", () => {
  test("serves cached response on repeat anonymous GET with public s-maxage", async () => {
    const { cache } = make_memory_cache();
    let calls = 0;
    const origin = vi.fn(
      async () =>
        new Response(`render-${++calls}`, {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "public, s-maxage=60, stale-while-revalidate=300",
            vary: "Accept",
          },
        })
    );

    const first_ctx = make_ctx();
    const first = await with_worker_cache(
      new Request("https://better.giving/marketplace", {
        headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
      }),
      first_ctx.ctx,
      origin,
      cache
    );
    expect(await first.text()).toBe("render-1");
    expect(origin).toHaveBeenCalledTimes(1);
    expect(first_ctx.ctx.waitUntil).toHaveBeenCalledTimes(1);
    await first_ctx.settled();
    expect(cache.put).toHaveBeenCalledTimes(1);

    // Different browser Accept header (still HTML) shares the same cache entry.
    const second_ctx = make_ctx();
    const second = await with_worker_cache(
      new Request("https://better.giving/marketplace", {
        headers: { accept: "*/*" },
      }),
      second_ctx.ctx,
      origin,
      cache
    );
    expect(await second.text()).toBe("render-1");
    expect(second.headers.get("cache-control")).toBe(
      "public, s-maxage=60, stale-while-revalidate=300"
    );
    expect(origin).toHaveBeenCalledTimes(1);
    expect(second_ctx.ctx.waitUntil).not.toHaveBeenCalled();
    // Both match and put received a headerless canonical key Request.
    const matched_key = (cache.match as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as Request;
    const put_key = (cache.put as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as Request;
    expect([...matched_key.headers.entries()]).toEqual([]);
    expect([...put_key.headers.entries()]).toEqual([]);
  });

  test("cache_key_for strips incoming request headers so browsers share one cache key", () => {
    const req = new Request("https://better.giving/marketplace?page=2", {
      headers: {
        accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        cookie: "cc_cookie=1; _ga=GA1.2.3",
        "user-agent": "Mozilla/5.0",
      },
    });
    const key = cache_key_for(req);
    expect(key.method).toBe("GET");
    expect(key.url).toBe("https://better.giving/marketplace?page=2");
    expect([...key.headers.entries()]).toEqual([]);
  });

  test("keeps HTML documents and React Router .data responses in separate cache keys", async () => {
    const { cache, entries } = make_memory_cache();
    const origin = vi.fn(async (url: string) =>
      url.includes(".data")
        ? new Response('["data-payload"]', {
            status: 200,
            headers: {
              "content-type": "text/x-script",
              "cache-control": "public, s-maxage=60",
            },
          })
        : new Response("<html>page</html>", {
            status: 200,
            headers: {
              "content-type": "text/html",
              "cache-control": "public, s-maxage=60",
            },
          })
    );

    const html_ctx = make_ctx();
    const html_req = new Request("https://better.giving/marketplace?page=2");
    const html = await with_worker_cache(
      html_req,
      html_ctx.ctx,
      () => origin(html_req.url),
      cache
    );
    await html_ctx.settled();

    const data_ctx = make_ctx();
    const data_req = new Request(
      "https://better.giving/marketplace.data?page=2&_routes=root"
    );
    const rr_data = await with_worker_cache(
      data_req,
      data_ctx.ctx,
      () => origin(data_req.url),
      cache
    );
    await data_ctx.settled();

    expect(await html.text()).toBe("<html>page</html>");
    expect(await rr_data.text()).toBe('["data-payload"]');
    expect(entries.size).toBe(2);
    expect(cache_key_for(html_req).url).toBe(
      "https://better.giving/marketplace?page=2"
    );
    expect(cache_key_for(data_req).url).toBe(
      "https://better.giving/marketplace.data?page=2&_routes=root"
    );
  });

  test("caches 301 and 308 redirects that declare public s-maxage", async () => {
    const { cache, entries } = make_memory_cache();
    for (const status of [301, 308]) {
      const { ctx, settled } = make_ctx();
      const res = await with_worker_cache(
        new Request(`https://better.giving/old-${status}`),
        ctx,
        async () =>
          new Response(null, {
            status,
            headers: {
              location: "https://better.giving/new",
              "cache-control": "public, max-age=3600, s-maxage=86400",
            },
          }),
        cache
      );
      await settled();
      expect(res.status).toBe(status);
    }
    expect(entries.size).toBe(2);
  });
});

describe("worker cache: request bypass rules", () => {
  test.each(["HEAD", "POST", "PUT", "PATCH", "DELETE"])(
    "bypasses cache on non-GET method %s",
    async (method) => {
      const { cache } = make_memory_cache();
      const { ctx } = make_ctx();
      const origin = vi.fn(
        async () =>
          new Response("ok", {
            headers: { "cache-control": "public, s-maxage=60" },
          })
      );

      await with_worker_cache(
        new Request("https://better.giving/marketplace", { method }),
        ctx,
        origin,
        cache
      );

      expect(origin).toHaveBeenCalledTimes(1);
      expect(cache.match).not.toHaveBeenCalled();
      expect(cache.put).not.toHaveBeenCalled();
    }
  );

  test("bypasses cache when Authorization header is present", async () => {
    const { cache } = make_memory_cache();
    const { ctx } = make_ctx();
    const origin = vi.fn(
      async () =>
        new Response("ok", {
          headers: { "cache-control": "public, s-maxage=60" },
        })
    );

    await with_worker_cache(
      new Request("https://better.giving/api/npos", {
        headers: { authorization: "Bearer secret" },
      }),
      ctx,
      origin,
      cache
    );

    expect(cache.match).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  test.each([
    "better-auth.session_token=tok",
    "__Secure-better-auth.session_token=tok",
    "__Host-better-auth.session_token=tok",
    "better-auth.session_data=jwe",
    "__Secure-better-auth.session_data=jwe",
    "__Secure-better-auth.session_data.0=chunk",
    "better-auth.admin_session=adm",
    "better-auth.oauth_state=st",
    "bg_site_session=site",
    "bg_site_flow=flow",
    "bg-session=legacy",
    "bg-draft=draft",
    "donations=intent1",
    "bg-toast=flash",
    "cc_cookie=1; __Secure-better-auth.session_token=tok; _ga=123",
  ])("bypasses cache on session/state cookie: %s", async (cookie) => {
    const { cache } = make_memory_cache();
    const { ctx } = make_ctx();
    const origin = vi.fn(
      async () =>
        new Response("ok", {
          headers: { "cache-control": "public, s-maxage=60" },
        })
    );

    await with_worker_cache(
      new Request("https://better.giving/", { headers: { cookie } }),
      ctx,
      origin,
      cache
    );

    expect(origin).toHaveBeenCalledTimes(1);
    expect(cache.match).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  test("does not bypass on analytics, consent, rail, or registration cookies without ?referrer=", () => {
    const req = new Request("https://better.giving/marketplace", {
      headers: {
        cookie:
          "cc_cookie=1; _ga=GA1.2.3; dashboard_rail=1; bg-registration=abc; not_donations=1",
      },
    });
    expect(should_bypass_request(req)).toBe(false);
  });

  test.each([
    "https://better.giving/?referrer=abc123",
    "https://better.giving/org/demo?foo=1&referrer=xyz",
    "https://better.giving/?referrer=",
  ])("bypasses cache when referrer query param is present: %s", async (url) => {
    const { cache } = make_memory_cache();
    const { ctx } = make_ctx();
    const origin = vi.fn(
      async () =>
        new Response("ok", {
          headers: { "cache-control": "public, s-maxage=60" },
        })
    );

    await with_worker_cache(new Request(url), ctx, origin, cache);

    expect(cache.match).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  test("bypasses cache when Accept prefers text/markdown so markdown and HTML never collide", async () => {
    const { cache } = make_memory_cache();
    const html_ctx = make_ctx();
    await with_worker_cache(
      new Request("https://better.giving/pricing", {
        headers: { accept: "text/html" },
      }),
      html_ctx.ctx,
      async () =>
        new Response("<h1>Pricing</h1>", {
          headers: {
            "content-type": "text/html",
            "cache-control": "public, s-maxage=60",
            vary: "Accept",
          },
        }),
      cache
    );
    await html_ctx.settled();

    const md_ctx = make_ctx();
    const md_origin = vi.fn(
      async () =>
        new Response("# Pricing\n", {
          headers: {
            "content-type": "text/markdown; charset=utf-8",
            "cache-control": "public, s-maxage=60",
            vary: "Accept",
          },
        })
    );
    const md_res = await with_worker_cache(
      new Request("https://better.giving/pricing", {
        headers: { accept: "text/markdown" },
      }),
      md_ctx.ctx,
      md_origin,
      cache
    );

    expect(await md_res.text()).toBe("# Pricing\n");
    expect(md_origin).toHaveBeenCalledTimes(1);
    expect(cache.put).toHaveBeenCalledTimes(1);
  });
});

describe("worker cache: response cacheability rules", () => {
  test.each([
    ["public, s-maxage=60", true],
    ["public, s-maxage=60, stale-while-revalidate=300", true],
    ["PUBLIC, Max-Age=3600, S-MaxAge=86400", true],
    ['public, s-maxage="60"', true],
    ["public, max-age=300", false],
    ["s-maxage=60", false],
    ["public, s-maxage=0", false],
    ["public, s-maxage=-10", false],
    ["public, s-maxage=abc", false],
    ["public, s-maxage", false],
    ["public, s-maxage=", false],
    ["public, s-maxage=9007199254740992", false],
    ["public, s-maxage=60, s-maxage=0", false],
    ["private, s-maxage=60", false],
    ["public, private, s-maxage=60", false],
    ['public, private="Set-Cookie", s-maxage=60', false],
    ["private, no-store", false],
    ["public, no-store, s-maxage=60", false],
    ["public, no-cache, s-maxage=60", false],
    ["", false],
  ])("Cache-Control %j -> cacheable=%s", (cc, expected) => {
    const res = new Response("ok", {
      status: 200,
      headers: cc ? { "cache-control": cc } : {},
    });
    expect(can_cache_response(res)).toBe(expected);
  });

  test("never stores a response that emits Set-Cookie", async () => {
    const { cache } = make_memory_cache();
    const { ctx, settled } = make_ctx();
    const res = await with_worker_cache(
      new Request("https://better.giving/"),
      ctx,
      async () =>
        new Response("ok", {
          status: 200,
          headers: {
            "cache-control": "public, s-maxage=60",
            "set-cookie": "bg-registration=abc; Path=/",
          },
        }),
      cache
    );
    await settled();
    expect(res.headers.get("set-cookie")).toContain("bg-registration=abc");
    expect(cache.put).not.toHaveBeenCalled();
  });

  test.each([
    ["Accept", true],
    ["Accept-Encoding", true],
    ["Accept-Encoding, Accept", true],
    ["*", false],
    ["Accept, *", false],
    ["cf-ipcountry", false],
    ["Cookie", false],
    ["Accept, cf-ipcountry", false],
  ])("Vary %j -> cacheable=%s", (vary, expected) => {
    const res = new Response("ok", {
      status: 200,
      headers: { "cache-control": "public, s-maxage=60", vary },
    });
    expect(can_cache_response(res)).toBe(expected);
  });

  test.each([201, 204, 206, 302, 303, 307, 400, 404, 429, 500])(
    "never caches status %d even with public s-maxage",
    (status) => {
      const res = new Response(status === 204 ? null : "body", {
        status,
        headers: { "cache-control": "public, s-maxage=60" },
      });
      expect(can_cache_response(res)).toBe(false);
    }
  );
});

describe("worker cache: runtime resilience", () => {
  test("passes straight through when caches.default is absent", async () => {
    vi.stubGlobal("caches", undefined);
    const { ctx } = make_ctx();
    const origin = vi.fn(
      async () =>
        new Response("fresh", {
          headers: { "cache-control": "public, s-maxage=60" },
        })
    );

    const res = await with_worker_cache(
      new Request("https://better.giving/"),
      ctx,
      origin
    );
    expect(await res.text()).toBe("fresh");
    expect(origin).toHaveBeenCalledTimes(1);
    expect(ctx.waitUntil).not.toHaveBeenCalled();
  });

  test("fails open when cache.match or cache.put rejects or throws synchronously", async () => {
    const cache: IWorkerCache = {
      match: vi.fn(async () => {
        throw new Error("cache read failed");
      }),
      put: vi.fn(() => {
        throw new Error("cache write threw synchronously");
      }),
    };
    const { ctx, settled } = make_ctx();
    const res = await with_worker_cache(
      new Request("https://better.giving/"),
      ctx,
      async () =>
        new Response("origin-ok", {
          headers: { "cache-control": "public, s-maxage=60" },
        }),
      cache
    );

    expect(await res.text()).toBe("origin-ok");
    await expect(settled()).resolves.toEqual([undefined]);
    expect(cache.match).toHaveBeenCalledTimes(1);
    expect(cache.put).toHaveBeenCalledTimes(1);
  });
});

import { describe, expect, test } from "vitest";
import { with_security_headers } from "./security-headers";

const apply = (path: string, init?: ResponseInit) =>
  with_security_headers(
    new Request(`https://x.test${path}`),
    new Response("ok", init)
  );

describe("with_security_headers", () => {
  test.each([
    "/",
    "/login",
    "/dashboard",
    "/forms/abc/edit",
    "/forms/",
    "/donate-widget/",
    "/donations/",
    "/admin/1/donations",
    "/dashboard/donations/123",
    "/form-embed.js/",
    "/form-embedXjs",
  ])("sets default security and frame headers on %s", (path) => {
    const res = apply(path);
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
  });

  test.each([
    "/forms/abc",
    "/forms/abc/",
    "/Forms/abc",
    "/donate-widget/42",
    "/donate-widget/42/",
    "/DONATE-WIDGET/42/",
    "/donations/don-1",
    "/donations/don-1/",
    "/Donations/don-1",
    "/form-embed.js",
    "/FORM-EMBED.JS",
    "/forms/abc?parent_origin=https%3A%2F%2Fnpo.org",
  ])(
    "sets referrer and permissions policies while omitting frame headers on embed route %s",
    (path) => {
      const res = apply(path);
      expect(res.headers.get("referrer-policy")).toBe(
        "strict-origin-when-cross-origin"
      );
      expect(res.headers.get("permissions-policy")).toBe(
        "camera=(), microphone=(), geolocation=()"
      );
      expect(res.headers.has("x-frame-options")).toBe(false);
      expect(res.headers.has("content-security-policy")).toBe(false);
    }
  );

  test.each([
    "/forms/abc/../abc/edit",
    "/forms/abc/..",
    "/forms/%2e%2e/login",
    "/donate-widget/42/../42/extra",
    "/donations/don-1/..",
  ])("normalizes traversal path %s before matching embed routes", (path) => {
    const res = apply(path);
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'self'"
    );
  });

  test("preserves stricter route-level headers without overwriting them", () => {
    const reset = apply("/login/reset", {
      headers: {
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "x-robots-tag": "noindex",
      },
    });
    expect(reset.headers.get("referrer-policy")).toBe("no-referrer");
    expect(reset.headers.get("cache-control")).toBe("no-store");
    expect(reset.headers.get("x-robots-tag")).toBe("noindex");
    expect(reset.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()"
    );
    expect(reset.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(reset.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'self'"
    );

    const custom = apply("/dashboard", {
      headers: {
        "x-frame-options": "DENY",
        "content-security-policy": "default-src 'none'",
        "permissions-policy": "geolocation=(self)",
      },
    });
    expect(custom.headers.get("x-frame-options")).toBe("DENY");
    expect(custom.headers.get("content-security-policy")).toBe(
      "default-src 'none'"
    );
    expect(custom.headers.get("permissions-policy")).toBe("geolocation=(self)");
    expect(custom.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin"
    );
  });

  test("handles immutable-header redirects and cached responses without throwing", async () => {
    const redirect_res = with_security_headers(
      new Request("https://x.test/login"),
      Response.redirect("https://x.test/dashboard", 302)
    );
    expect(redirect_res.status).toBe(302);
    expect(redirect_res.headers.get("location")).toBe(
      "https://x.test/dashboard"
    );
    expect(redirect_res.headers.get("x-frame-options")).toBe("SAMEORIGIN");

    // `caches.default.match()` returns a Response whose Headers throw on mutation.
    const cached = new Response("cached-body", {
      status: 200,
      headers: { "cache-control": "public, s-maxage=60" },
    });
    for (const method of ["set", "append", "delete"] as const) {
      Object.defineProperty(cached.headers, method, {
        value: () => {
          throw new TypeError("Can't modify immutable headers.");
        },
      });
    }
    const cached_out = with_security_headers(
      new Request("https://x.test/marketplace"),
      cached
    );
    expect(cached_out.status).toBe(200);
    expect(cached_out.headers.get("cache-control")).toBe("public, s-maxage=60");
    expect(cached_out.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(await cached_out.text()).toBe("cached-body");
  });

  test.each([204, 304])("preserves null-body status %d", (status) => {
    const res = with_security_headers(
      new Request("https://x.test/api/ping"),
      new Response(null, { status })
    );
    expect(res.status).toBe(status);
    expect(res.body).toBeNull();
    expect(res.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin"
    );
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  test("returns 101 switching-protocols responses untouched", () => {
    const upgrade = new Response(null, { status: 200 });
    Object.defineProperty(upgrade, "status", { value: 101 });

    const out = with_security_headers(
      new Request("https://x.test/ws"),
      upgrade
    );
    expect(out).toBe(upgrade);
    expect(out.status).toBe(101);
  });

  test("preserves multiple Set-Cookie headers", () => {
    const origin = new Response("ok");
    origin.headers.append("set-cookie", "a=1; Path=/");
    origin.headers.append("set-cookie", "b=2; Path=/; HttpOnly");

    const res = with_security_headers(
      new Request("https://x.test/login"),
      origin
    );
    expect(res.headers.getSetCookie()).toEqual([
      "a=1; Path=/",
      "b=2; Path=/; HttpOnly",
    ]);
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  test("passes streaming response bodies through without buffering", async () => {
    const { readable, writable } = new TransformStream<Uint8Array>();
    const writer = writable.getWriter();
    const origin = new Response(readable, {
      status: 200,
      statusText: "Stream OK",
      headers: { "content-type": "text/html" },
    });

    const res = with_security_headers(new Request("https://x.test/"), origin);
    expect(origin.bodyUsed).toBe(false);
    expect(res.status).toBe(200);
    expect(res.statusText).toBe("Stream OK");
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const first_write = writer.write(new TextEncoder().encode("chunk-1 "));
    const first = await reader.read();
    await first_write;
    expect(decoder.decode(first.value)).toBe("chunk-1 ");

    const second_write = writer.write(new TextEncoder().encode("chunk-2"));
    const second = await reader.read();
    await second_write;
    expect(decoder.decode(second.value)).toBe("chunk-2");

    await writer.close();
    expect((await reader.read()).done).toBe(true);
  });

  test("applies security headers to 429 rate-limit responses", async () => {
    const limited = new Response(
      "Too many requests. Try again in 60 seconds.",
      {
        status: 429,
        headers: {
          "retry-after": "60",
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        },
      }
    );

    const res = with_security_headers(
      new Request("https://x.test/login", { method: "POST" }),
      limited
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(res.headers.get("cache-control")).toBe("no-store");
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
    expect(await res.text()).toBe(
      "Too many requests. Try again in 60 seconds."
    );
  });
});

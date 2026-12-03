import { afterEach, describe, expect, it, test, vi } from "vitest";
import {
  create_hosting_client,
  HostingError,
  hosting_client,
  hosting_off_reason,
  scrub,
} from "./client";

const TOKEN = "tok_hosting_secret_value";
const KEY = `spk_${"A".repeat(43)}`;

interface ISeen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  redirect: RequestRedirect | undefined;
}

function client(
  answer: (seen: ISeen) => Response | Promise<Response>,
  timeout_ms?: number
) {
  const seen: ISeen[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const s: ISeen = {
      url,
      method: init.method ?? "GET",
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(init.body as string) : undefined,
      redirect: init.redirect,
    };
    seen.push(s);
    // fetch rejects with the signal's reason once the signal aborts
    const aborted = new Promise<never>((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
    return Promise.race([Promise.resolve(answer(s)), aborted]);
  }) as unknown as typeof fetch;
  return {
    seen,
    c: create_hosting_client({
      url: "https://hosting.test/",
      token: TOKEN,
      fetch: fetcher,
      timeout_ms,
    }),
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const problem = (status: number, detail: string) =>
  new Response(
    JSON.stringify({ type: "about:blank", title: "Problem", status, detail }),
    { status, headers: { "content-type": "application/problem+json" } }
  );

const TENANT = { label: "hope", npo_id: 1, state: "live" };
const BODY = {
  npo_id: 1,
  org: { name: "n", ein: null, website: null, country: null },
  members: [],
};

describe("requests", () => {
  test("sends the bearer token and a site idempotency key on put_tenant", async () => {
    const { c, seen } = client(() => json(TENANT, 201));
    const r = await c.put_tenant("hope", { ...BODY, partner_key: KEY });
    expect(r.created).toBe(true);
    expect(seen[0].url).toBe("https://hosting.test/v1/tenants/hope");
    expect(seen[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0].headers["idempotency-key"]).toBe("site-1");
  });

  test("a 200 answer to put_tenant is a repeat, not a creation", async () => {
    const { c } = client(() => json(TENANT, 200));
    expect((await c.put_tenant("hope", BODY)).created).toBe(false);
  });

  test("put_events and stop_release carry their idempotency keys", async () => {
    const { c, seen } = client((s) =>
      s.url.endsWith("/events") ? new Response(null, { status: 204 }) : json({})
    );
    await c.put_events("hope", { npo_id: 9, url: "https://x", secret: "s" });
    await c.stop_release("rel-1");
    expect(seen[0].headers["idempotency-key"]).toBe("events-9");
    expect(seen[1].headers["idempotency-key"]).toBe("stop-rel-1");
    expect(seen[1].method).toBe("POST");
  });

  // a followed redirect would carry the bearer token to wherever it points
  test("never follows a redirect", async () => {
    const { c, seen } = client(() => json(TENANT));
    await c.get_tenant("hope");
    expect(seen[0].redirect).toBe("error");
  });

  test("a 404 on a read is null", async () => {
    const { c } = client(() => problem(404, "no"));
    expect(await c.get_tenant("hope")).toBeNull();
    expect(await c.get_release("r")).toBeNull();
  });

  test("list_tenants passes the cursor and limit", async () => {
    const { c, seen } = client(() => json({ items: [], next_cursor: null }));
    await c.list_tenants({ cursor: "abc", limit: 50 });
    expect(seen[0].url).toBe(
      "https://hosting.test/v1/tenants?cursor=abc&limit=50"
    );
  });
});

describe("errors", () => {
  test.each([500, 502, 503, 429])("%i is retryable", async (status) => {
    const { c } = client(() => problem(status, "later"));
    const err = await c.get_release("r").catch((e) => e);
    expect(err).toBeInstanceOf(HostingError);
    expect(err.retryable).toBe(true);
    expect(err.status).toBe(status);
  });

  test.each([400, 409, 422])("%i is final", async (status) => {
    const { c } = client(() => problem(status, "no"));
    const err = await c.put_tenant("hope", BODY).catch((e) => e);
    expect(err.retryable).toBe(false);
    expect(err.status).toBe(status);
    expect(err.message).toContain("no");
  });

  test("a timeout is retryable", async () => {
    const { c } = client(() => new Promise(() => {}), 20);
    const err = await c.get_tenant("hope").catch((e) => e);
    expect(err).toMatchObject({ retryable: true, code: "timeout" });
  });

  test("an unreachable host is retryable and its message holds no url", async () => {
    const c = create_hosting_client({
      url: "https://hosting.test",
      token: TOKEN,
      fetch: (async () => {
        throw new TypeError(`fetch failed https://hosting.test ${TOKEN}`);
      }) as unknown as typeof fetch,
    });
    const err = await c.get_tenant("hope").catch((e) => e);
    expect(err.retryable).toBe(true);
    expect(JSON.stringify([err.message, err.code])).not.toContain(TOKEN);
    expect(err.message).not.toContain("hosting.test");
  });

  test("the token and a key echoed in the problem never reach the error", async () => {
    const { c } = client(() =>
      problem(422, `bad ${KEY} with Bearer ${TOKEN} and whsec_abc123+/=`)
    );
    const err = await c
      .put_tenant("hope", { ...BODY, partner_key: KEY })
      .catch((e) => e);
    const text = `${err.message} ${err.code} ${err.stack}`;
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("whsec_abc123");
  });

  test("a long problem detail is cut to 500 characters", async () => {
    const { c } = client(() => problem(422, "x".repeat(2000)));
    const err = await c.put_tenant("hope", BODY).catch((e) => e);
    expect(err.message).toHaveLength(500);
  });

  test("scrub keeps at most 500 characters", () => {
    expect(scrub("a".repeat(501))).toBe("a".repeat(500));
    expect(scrub("a".repeat(500))).toBe("a".repeat(500));
  });

  // today a 200 that is not JSON escapes as the parser's own error, which
  // provision_site rethrows with a key already minted and the row `creating`
  test("a 200 answer that is not JSON throws the parser's SyntaxError (today)", async () => {
    const { c } = client(() => new Response("<html>gateway</html>"));
    await expect(c.get_tenant("hope")).rejects.toBeInstanceOf(SyntaxError);
  });

  it.fails("a 200 answer that is not JSON is a HostingError (bug: raw SyntaxError)", async () => {
    const { c } = client(() => new Response("<html>gateway</html>"));
    await expect(c.get_tenant("hope")).rejects.toBeInstanceOf(HostingError);
  });

  test("scrub removes a token anywhere in the text", () => {
    expect(scrub(`a ${TOKEN} b`, TOKEN)).toBe("a [redacted] b");
  });
});

describe("hosting_client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("sends the trimmed token to the trimmed url", async () => {
    const fetcher = vi.fn(async () => json(TENANT));
    vi.stubGlobal("fetch", fetcher);

    const c = hosting_client({ url: " https://h.test/ ", token: " t0k " })!;
    await c.get_tenant("hope");

    const [url, init] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://h.test/v1/tenants/hope");
    expect((init.headers as Record<string, string>).authorization).toBe(
      "Bearer t0k"
    );
  });
});

describe("hosting off", () => {
  test("is null when the url or the token is unset or blank", () => {
    expect(hosting_client({})).toBeNull();
    expect(hosting_client({ url: "https://h.test" })).toBeNull();
    expect(hosting_client({ token: "t" })).toBeNull();
    expect(hosting_client({ url: " ", token: " " })).toBeNull();
    expect(
      hosting_client({ url: "https://h.test", token: "t" })
    ).not.toBeNull();
  });

  test("names the one key a half-set pair lacks", () => {
    expect(hosting_off_reason({})).toBe("hosting is off");
    expect(hosting_off_reason({ url: " ", token: "" })).toBe("hosting is off");
    expect(hosting_off_reason({ url: "https://h.test" })).toBe(
      "hosting is off: HOSTING_TOKEN is not set"
    );
    expect(hosting_off_reason({ url: " ", token: "t" })).toBe(
      "hosting is off: HOSTING_URL is not set"
    );
  });
});

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  create_hosting_client,
  HOSTING_CONTROL_ORIGIN,
  HostingError,
  hosting_client,
  hosting_off_reason,
  scrub,
} from "./client";
import { FakeHosting } from "./fake";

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
  org: {
    name: "n",
    ein: null,
    website: null,
    country: null,
    address: { street: null, city: null, state: null, postal_code: null },
    notify_email: "a@b.test",
  },
  members: [],
};

describe("requests", () => {
  test("sends the bearer token and a site idempotency key on put_tenant", async () => {
    const { c, seen } = client(() => json(TENANT, 201));
    const r = await c.put_tenant("hope", BODY, "k1");
    expect(r.created).toBe(true);
    expect(seen[0].url).toBe("https://hosting.test/v1/tenants/hope");
    expect(seen[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0].headers["idempotency-key"]).toBe("site-1-k1");
  });

  test("Service Binding mode calls HOSTING_CONTROL with placeholder origin and no Authorization header", async () => {
    const seen: ISeen[] = [];
    const binding = {
      fetch: vi.fn(
        async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input.toString();
          seen.push({
            url,
            method: init?.method ?? "GET",
            headers: (init?.headers ?? {}) as Record<string, string>,
            body: init?.body ? JSON.parse(init.body as string) : undefined,
            redirect: init?.redirect,
          });
          if (url.endsWith("/v1/releases?limit=10")) {
            return json({
              items: [{ id: "rel-1", version: "1", state: "running" }],
            });
          }
          return json(TENANT, 201);
        }
      ),
    };
    const c = create_hosting_client({ binding });

    const put = await c.put_tenant("hope", BODY, "k1");
    const releases = await c.list_releases(10);

    expect(put.created).toBe(true);
    expect(seen[0].url).toBe(`${HOSTING_CONTROL_ORIGIN}/v1/tenants/hope`);
    expect(seen[0].headers.authorization).toBeUndefined();
    expect(seen[0].headers["idempotency-key"]).toBe("site-1-k1");
    expect(releases).toEqual([{ id: "rel-1", version: "1", state: "running" }]);
    expect(seen[1].url).toBe(`${HOSTING_CONTROL_ORIGIN}/v1/releases?limit=10`);
    expect(seen[1].headers.authorization).toBeUndefined();
    expect(seen[0].redirect).toBe("error");
    expect(seen[1].redirect).toBe("error");
  });

  test("Service Binding mode scrubs echoed secrets on 422 and maps TimeoutError to retryable HostingError", async () => {
    const connector_key = "bgc_Qw3rTy9uIoP1aSdF5gHjK7lZxC2vBn4MqWeRtYuIoPa";
    const err_client = create_hosting_client({
      binding: {
        fetch: vi.fn(async () =>
          problem(422, `bad connector_key ${connector_key}`)
        ),
      },
    });
    const err = await err_client
      .put_tenant("hope", { ...BODY, connector_key }, "k1")
      .catch((e) => e);
    expect(err).toBeInstanceOf(HostingError);
    expect(err.status).toBe(422);
    expect(err.retryable).toBe(false);
    expect(err.message).not.toContain(connector_key);

    const timeout_client = create_hosting_client({
      binding: {
        fetch: vi.fn(async () => {
          throw new DOMException("timed out", "TimeoutError");
        }),
      },
    });
    const t_err = await timeout_client.get_tenant("hope").catch((e) => e);
    expect(t_err).toBeInstanceOf(HostingError);
    expect(t_err.status).toBeNull();
    expect(t_err.retryable).toBe(true);
  });

  test("a refusal that echoes the connector key is cleaned of it", async () => {
    const connector_key = "Qw3rTy9uIoP1aSdF5gHjK7lZxC2vBn4MqWeRtYuIoPa";
    const { c } = client(() =>
      problem(400, `bad connector_key ${connector_key}`)
    );
    const err = await c
      .put_tenant("hope", { ...BODY, connector_key }, "k1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostingError);
    expect((err as HostingError).message).not.toContain(connector_key);
    expect((err as HostingError).message).toContain("[redacted]");
  });

  test("a 200 answer to put_tenant is a repeat, not a creation", async () => {
    const { c } = client(() => json(TENANT, 200));
    expect((await c.put_tenant("hope", BODY, "k1")).created).toBe(false);
  });

  test("stop_release carries its idempotency key", async () => {
    const { c, seen } = client(() => json({}));
    await c.stop_release("rel-1");
    expect(seen[0].headers["idempotency-key"]).toBe("stop-rel-1");
    expect(seen[0].method).toBe("POST");
  });

  // tests asserting a key against the fake prove the client only while the two agree
  test("the fake records the idempotency key the client sends, on every keyed call", async () => {
    const { c, seen } = client(() => json(TENANT));
    const fake = new FakeHosting();
    fake.releases.set("rel-1", {
      id: "rel-1",
      version: "1",
      state: "running",
      total: 1,
      done: 0,
      failed: 0,
      started_at: null,
      stopped_at: null,
    });
    for (const h of [c, fake]) {
      await h.put_tenant("hope", BODY, "k1");
      await h.stop_release("rel-1");
    }
    expect(fake.calls.map((f) => f.idempotency_key)).toEqual(
      seen.map((s) => s.headers["idempotency-key"])
    );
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
    const err = await c.put_tenant("hope", BODY, "k1").catch((e) => e);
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
    const err = await c.put_tenant("hope", BODY, "k1").catch((e) => e);
    const text = `${err.message} ${err.code} ${err.stack}`;
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("whsec_abc123");
  });

  test("a long problem detail is cut to 500 characters", async () => {
    const { c } = client(() => problem(422, "x".repeat(2000)));
    const err = await c.put_tenant("hope", BODY, "k1").catch((e) => e);
    expect(err.message).toHaveLength(500);
  });

  test("scrub keeps at most 500 characters", () => {
    expect(scrub("a".repeat(501))).toBe("a".repeat(500));
    expect(scrub("a".repeat(500))).toBe("a".repeat(500));
  });

  test("a 200 answer that is not JSON is a retryable HostingError", async () => {
    const { c } = client(() => new Response("<html>gateway</html>"));
    await expect(c.get_tenant("hope")).rejects.toMatchObject({
      name: "HostingError",
      retryable: true,
      code: "bad_body",
    });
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

  test("prefers the HOSTING_CONTROL binding over HOSTING_URL and HOSTING_TOKEN", async () => {
    const fetcher = vi.fn(async () => json(TENANT));
    vi.stubGlobal("fetch", fetcher);
    const binding = { fetch: vi.fn(async () => json(TENANT)) };

    const c = hosting_client({
      url: "https://h.test",
      token: "t0k",
      binding,
    })!;
    await c.get_tenant("hope");

    expect(binding.fetch).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
    const [url, init] = binding.fetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(`${HOSTING_CONTROL_ORIGIN}/v1/tenants/hope`);
    expect(
      (init.headers as Record<string, string>).authorization
    ).toBeUndefined();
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
    expect(hosting_client({ binding: { fetch: vi.fn() } })).not.toBeNull();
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

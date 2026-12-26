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
  timeout_ms?: number,
  put_timeout_ms?: number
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
      put_timeout_ms,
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

  test("put_tenant answers the join links apart from the tenant", async () => {
    const link = {
      email: "ada@hope.test",
      joinUrl: "https://hope.better.giving/join?token=abc",
      expiresAt: "2026-12-26T00:00:00.000Z",
    };
    const { c } = client(() => json({ ...TENANT, invitations: [link] }, 201));
    const r = await c.put_tenant("hope", BODY, "k1");
    expect(r.tenant).toEqual(TENANT);
    expect(r.invitations).toEqual([
      {
        email: link.email,
        join_url: link.joinUrl,
        expires_at: link.expiresAt,
      },
    ]);
  });

  test("an answer with no invitations, as a replay gives, has no links", async () => {
    const { c } = client(() => json({ ...TENANT, invitations: [] }, 200));
    expect((await c.put_tenant("hope", BODY, "k1")).invitations).toEqual([]);
    const { c: older } = client(() => json(TENANT, 200));
    expect((await older.put_tenant("hope", BODY, "k1")).invitations).toEqual(
      []
    );
  });

  const TOKEN_URL = "https://x/join?token=abc";
  const GOOD = {
    email: "a@b.test",
    joinUrl: TOKEN_URL,
    expiresAt: "2026-12-26T00:00:00Z",
  };
  test.each([
    ["not a list", { email: "a@b.test", joinUrl: TOKEN_URL }],
    [
      "a link that is not https",
      [{ ...GOOD, joinUrl: "http://x/join?token=abc" }],
    ],
    ["no expiry", [{ email: "a@b.test", joinUrl: TOKEN_URL }]],
    ["no email", [{ joinUrl: TOKEN_URL, expiresAt: GOOD.expiresAt }]],
    ["a null entry", [GOOD, null]],
    ["a join url that is not a string", [GOOD, { ...GOOD, joinUrl: 42 }]],
    ["an expiry that is not a date", [{ ...GOOD, expiresAt: "next tuesday" }]],
  ])(
    "join links that are %s are a retryable error that names no link",
    async (_, invitations) => {
      // every case carries a link, so the message check can fail
      expect(JSON.stringify(invitations)).toContain("token=abc");
      const { c } = client(() => json({ ...TENANT, invitations }, 201));
      const err = await c.put_tenant("hope", BODY, "k1").catch((e) => e);
      expect(err).toBeInstanceOf(HostingError);
      expect(err.retryable).toBe(true);
      expect(err.message).not.toContain("token=abc");
      expect(err.message).not.toContain("a@b.test");
    }
  );

  test("stop_release carries its idempotency key", async () => {
    const { c, seen } = client(() => json({}));
    await c.stop_release("rel-1");
    expect(seen[0].headers["idempotency-key"]).toBe("stop-rel-1");
    expect(seen[0].method).toBe("POST");
  });

  // tests asserting a key against the fake prove the client only while the two agree
  test("the fake records the idempotency key the client sends, on every keyed call", async () => {
    const { c, seen } = client((s) =>
      s.url.endsWith("/notification-address")
        ? new Response(null, { status: 200 })
        : json(TENANT)
    );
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
      await h.put_notification_address("hope", {
        version: 7,
        email: "ops@example.org",
      });
      await h.stop_release("rel-1");
    }
    expect(fake.calls.map((f) => f.idempotency_key)).toEqual(
      seen.map((s) => s.headers["idempotency-key"])
    );
  });

  test("put_notification_address routes over Service Binding, requires empty 200, and scrubs echoed email", async () => {
    const seen: ISeen[] = [];
    const binding = {
      fetch: vi.fn(
        async (input: string | URL | Request, init?: RequestInit) => {
          seen.push({
            url: typeof input === "string" ? input : input.toString(),
            method: init?.method ?? "GET",
            headers: (init?.headers ?? {}) as Record<string, string>,
            body: init?.body ? JSON.parse(init.body as string) : undefined,
            redirect: init?.redirect,
          });
          return new Response(null, { status: 200 });
        }
      ),
    };
    const c = create_hosting_client({ binding });
    await c.put_notification_address("hope", {
      version: 7,
      email: "Ops@example.org",
    });
    expect(seen[0]).toMatchObject({
      url: `${HOSTING_CONTROL_ORIGIN}/v1/tenants/hope/notification-address`,
      method: "PUT",
      body: { version: 7, email: "Ops@example.org" },
      redirect: "error",
    });
    expect(seen[0].headers["idempotency-key"]).toBe("notification-address-7");
    expect(seen[0].headers.authorization).toBeUndefined();

    const non_empty = create_hosting_client({
      binding: {
        fetch: vi.fn(async () => new Response("queued", { status: 200 })),
      },
    });
    await expect(
      non_empty.put_notification_address("hope", { version: 7, email: null })
    ).rejects.toMatchObject({
      name: "HostingError",
      status: 200,
      retryable: false,
      code: "invalid_ack",
    });

    const wrong_ok = create_hosting_client({
      binding: {
        fetch: vi.fn(async () => new Response(null, { status: 204 })),
      },
    });
    await expect(
      wrong_ok.put_notification_address("hope", { version: 7, email: null })
    ).rejects.toMatchObject({
      name: "HostingError",
      status: 204,
      retryable: false,
      code: "invalid_ack",
    });

    const body_timeout = create_hosting_client({
      binding: {
        fetch: vi.fn(async () => ({
          ok: true,
          status: 200,
          text: async () => {
            throw new DOMException("timed out", "TimeoutError");
          },
        })) as unknown as typeof fetch,
      },
    });
    await expect(
      body_timeout.put_notification_address("hope", { version: 7, email: null })
    ).rejects.toMatchObject({
      name: "HostingError",
      status: null,
      retryable: true,
      code: "timeout",
    });

    const body_drop = create_hosting_client({
      binding: {
        fetch: vi.fn(async () => ({
          ok: true,
          status: 200,
          text: async () => {
            throw new TypeError("stream closed");
          },
        })) as unknown as typeof fetch,
      },
    });
    await expect(
      body_drop.put_notification_address("hope", { version: 7, email: null })
    ).rejects.toMatchObject({
      name: "HostingError",
      status: null,
      retryable: true,
      code: "unreachable",
    });

    const echoed = create_hosting_client({
      binding: {
        fetch: vi.fn(async () => problem(422, "bad address Ops@example.org")),
      },
    });
    const err = await echoed
      .put_notification_address("hope", {
        version: 7,
        email: "Ops@example.org",
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostingError);
    expect((err as HostingError).message).not.toContain("Ops@example.org");
    expect((err as HostingError).message).toContain("[redacted]");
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

  test("put_tenant defaults to 90s while fast read and stop calls stay at 15s", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    try {
      const { c } = client((s) =>
        s.url.includes("/v1/tenants?")
          ? json({ items: [], next_cursor: null })
          : s.url.endsWith("/v1/releases")
            ? json({ items: [] })
            : json(TENANT, s.method === "PUT" ? 201 : 200)
      );
      await c.put_tenant("hope", BODY, "k1");
      await c.get_tenant("hope");
      await c.list_tenants();
      await c.get_release("rel-1");
      await c.list_releases();
      await c.stop_release("rel-1");

      expect(spy.mock.calls.map(([ms]) => ms)).toEqual([
        90_000, 15_000, 15_000, 15_000, 15_000, 15_000,
      ]);

      spy.mockClear();
      const binding_client = create_hosting_client({
        binding: { fetch: vi.fn(async () => json(TENANT, 201)) },
      });
      await binding_client.put_tenant("hope", BODY, "k2");
      await binding_client.get_tenant("hope");
      expect(spy.mock.calls.map(([ms]) => ms)).toEqual([90_000, 15_000]);
    } finally {
      spy.mockRestore();
    }
  });

  test("timeout_ms and put_timeout_ms overrides apply independently in both URL and Service Binding modes", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    try {
      const { c: put_only } = client(
        (s) => json(TENANT, s.method === "PUT" ? 201 : 200),
        undefined,
        45_000
      );
      await put_only.put_tenant("hope", BODY, "k1");
      await put_only.get_tenant("hope");
      expect(spy.mock.calls.map(([ms]) => ms)).toEqual([45_000, 15_000]);

      spy.mockClear();
      const { c: global_cap } = client(
        (s) => json(TENANT, s.method === "PUT" ? 201 : 200),
        3_000
      );
      await global_cap.put_tenant("hope", BODY, "k2");
      await global_cap.get_tenant("hope");
      expect(spy.mock.calls.map(([ms]) => ms)).toEqual([3_000, 3_000]);

      spy.mockClear();
      const binding_both = create_hosting_client({
        binding: { fetch: vi.fn(async () => json(TENANT, 201)) },
        timeout_ms: 4_000,
        put_timeout_ms: 60_000,
      });
      await binding_both.put_tenant("hope", BODY, "k3");
      await binding_both.get_tenant("hope");
      expect(spy.mock.calls.map(([ms]) => ms)).toEqual([60_000, 4_000]);
    } finally {
      spy.mockRestore();
    }
  });

  test("a hanging put_tenant aborts at put_timeout_ms as a retryable timeout", async () => {
    const { c } = client(() => new Promise(() => {}), 5_000, 20);
    const err = await c.put_tenant("hope", BODY, "k1").catch((e) => e);
    expect(err).toMatchObject({
      status: null,
      retryable: true,
      code: "timeout",
    });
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

  test("scrub removes a token anywhere in the text and redacts prefixed connector keys", () => {
    expect(scrub(`a ${TOKEN} b`, TOKEN)).toBe("a [redacted] b");
    const connector = `bgc_${"B".repeat(43)}`;
    expect(scrub(`failed with ${connector}`)).toBe("failed with [redacted]");
  });

  test("scrub redacts a client secret", () => {
    const secret = `bgcs_${"C".repeat(43)}`;
    expect(scrub(`rejected ${secret} here`)).toBe("rejected [redacted] here");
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

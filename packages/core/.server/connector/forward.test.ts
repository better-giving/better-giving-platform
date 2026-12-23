import { env as worker_env } from "cloudflare:workers";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { FakeHosting } from "../hosting/fake";
import { provision_site } from "../hosting/provision";
import { get_site, update_site } from "../hosting/registry";
import type { DbOrTx } from "../pg/queries/helpers";
import { user } from "../pg/schema/auth";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import {
  partner_keys,
  partner_tenants,
  partner_webhook_endpoints,
} from "../pg/schema/partner";
import { user_npo_memberships } from "../pg/schema/user";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";

const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

const gate = vi.hoisted(() => ({ npo_id: 0 }));
vi.mock("./gate", () => ({
  require_live_key: async () => ({
    id: "k1",
    npo_id: gate.npo_id,
    allowed_by: "u1",
  }),
  reserve_keyed: () => ({}),
}));

const { open_key } = await import("./http");
const { forward_if_hosted } = await import("./forward");

let t: TestDb;
const as_db = (x: unknown) => x as DbOrTx;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);

afterAll(async () => {
  await t?.client.close();
});

const fetch_mock = vi.fn();

beforeEach(async () => {
  await t.db.delete(hosted_sites);
  await t.db.delete(partner_webhook_endpoints);
  await t.db.delete(partner_keys);
  await t.db.delete(partner_tenants);
  await t.db.delete(user_npo_memberships);
  await t.db.delete(npos);
  await t.db.delete(user);
  report_error.mockClear();
  fetch_mock.mockReset();
  fetch_mock.mockImplementation(async () =>
    Response.json({ items: [] }, { status: 200 })
  );
  vi.stubGlobal("fetch", fetch_mock);
});

afterEach(() => {
  delete (worker_env as Record<string, unknown>).TENANT_INGRESS;
  vi.unstubAllGlobals();
});

let n = 0;
async function hosted_npo() {
  const npo = (await seed_npo(t.db, {
    slug: "hope-water",
    name: "Hope Water",
    registration_number: `EIN-FW${++n}`,
  }))!;
  const u = (await seed_user(t.db, `admin-${n}@hope.test`))!;
  await t.db
    .insert(user_npo_memberships)
    .values({ user_id: u.id, npo_id: npo.id });
  const hosting = new FakeHosting();
  await provision_site({
    db: as_db(t.db),
    hosting,
    npo_id: npo.id,
    by: null,
    send: {
      transport: async () => ({ status: 204, reason: null, excerpt: "" }),
    } as never,
  });
  gate.npo_id = npo.id;
  return { npo, key: hosting.stored_connector_keys.get("hope-water")! };
}

const req = (path: string, init?: RequestInit) =>
  new Request(`https://bg.test${path}`, init);

describe("a hosted, ready nonprofit", () => {
  test("a list read goes to its site with the site's bearer", async () => {
    const { key } = await hosted_npo();

    const res = await open_key(
      as_db(t.db),
      req("/connector/v1/campaigns?limit=5&cursor=abc", {
        headers: { authorization: "Bearer cnk_platform_key" },
      })
    );

    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(200);
    expect(await (res as Response).json()).toEqual({ items: [] });
    const [url, init] = fetch_mock.mock.calls[0];
    expect(url).toBe(
      "https://hope-water.better.giving/connector/v1/campaigns?limit=5&cursor=abc"
    );
    expect(init.method).toBe("GET");
    expect(init.headers.get("authorization")).toBe(`Bearer ${key}`);
    expect(init.body).toBeUndefined();
    // the bearer is never sent where the site points next, and never waits long
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  test("a write carries its method, body and idempotency key, and the site's problem comes back as sent", async () => {
    await hosted_npo();
    fetch_mock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "invalid", status: 422 }), {
        status: 422,
        headers: { "content-type": "application/problem+json" },
      })
    );
    const body = JSON.stringify({ title: "Wells" });

    const res = (await open_key(
      as_db(t.db),
      req("/connector/v1/campaigns/c1/settings", {
        method: "PATCH",
        body,
        headers: {
          "content-type": "application/json",
          "idempotency-key": "idem-1",
          authorization: "Bearer cnk_platform_key",
        },
      })
    )) as Response;

    expect(res.status).toBe(422);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(await res.json()).toEqual({ code: "invalid", status: 422 });
    const [url, init] = fetch_mock.mock.calls[0];
    expect(url).toBe(
      "https://hope-water.better.giving/connector/v1/campaigns/c1/settings"
    );
    expect(init.method).toBe("PATCH");
    expect(new TextDecoder().decode(init.body)).toBe(body);
    expect(init.headers.get("idempotency-key")).toBe("idem-1");
    expect(init.headers.get("content-type")).toBe("application/json");
  });

  test("the caller cannot change the host", async () => {
    const { npo } = await hosted_npo();

    await forward_if_hosted(
      as_db(t.db),
      req("//evil.example/connector/v1/campaigns", {
        headers: {
          host: "evil.example",
          "x-forwarded-host": "evil.example",
        },
      }),
      npo.id
    );

    const [url] = fetch_mock.mock.calls[0];
    expect(new URL(url).host).toBe("hope-water.better.giving");
    expect(fetch_mock.mock.calls[0][1].headers.has("host")).toBe(false);
  });

  test("a refused key is answered plainly and reported once with the nonprofit id", async () => {
    const { npo, key } = await hosted_npo();
    fetch_mock.mockImplementation(
      async () => new Response("{}", { status: 401 })
    );

    const first = (await forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns"),
      npo.id
    )) as Response;
    const second = (await forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns"),
      npo.id
    )) as Response;

    for (const res of [first, second]) {
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.code).toBe("site_disconnected");
      expect(JSON.stringify(body)).not.toContain(key);
    }
    expect(report_error).toHaveBeenCalledOnce();
    expect(report_error.mock.calls[0][1]).toMatchObject({ npo_id: npo.id });
    expect(report_error.mock.calls[0][0].message).not.toContain(key);
  });
});

describe("a site that is down", () => {
  const ask = (npo_id: number) =>
    forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns"),
      npo_id
    ) as Promise<Response>;

  test("a 5xx is reported once with the nonprofit id and the status; the caller's answer stays the site's", async () => {
    const { npo } = await hosted_npo();
    fetch_mock.mockImplementation(
      async () =>
        new Response(JSON.stringify({ code: "internal_error" }), {
          status: 503,
          headers: { "content-type": "application/problem+json" },
        })
    );

    expect((await ask(npo.id)).status).toBe(503);
    expect((await ask(npo.id)).status).toBe(503);

    expect(report_error).toHaveBeenCalledOnce();
    expect(report_error.mock.calls[0][1]).toMatchObject({
      npo_id: npo.id,
      status: 503,
    });
  });

  test("a timeout or unreachable site is reported once, and still answered with the plain 502", async () => {
    const { npo } = await hosted_npo();
    fetch_mock.mockRejectedValue(new DOMException("t", "TimeoutError"));

    for (let i = 0; i < 2; i++) {
      const res = await ask(npo.id);
      expect(res.status).toBe(502);
      expect((await res.json()).code).toBe("site_unavailable");
    }

    expect(report_error).toHaveBeenCalledOnce();
    expect(report_error.mock.calls[0][1]).toMatchObject({
      npo_id: npo.id,
      status: null,
    });
  });

  test("a healthy answer re-arms the report for the next outage", async () => {
    const { npo } = await hosted_npo();
    const down = () =>
      new Response(JSON.stringify({ code: "internal_error" }), {
        status: 503,
        headers: { "content-type": "application/problem+json" },
      });

    fetch_mock.mockResolvedValueOnce(down());
    await ask(npo.id);
    fetch_mock.mockResolvedValueOnce(down());
    await ask(npo.id);
    expect(report_error).toHaveBeenCalledOnce();

    expect((await ask(npo.id)).status).toBe(200);
    fetch_mock.mockResolvedValueOnce(down());
    await ask(npo.id);

    expect(report_error).toHaveBeenCalledTimes(2);
    expect(report_error.mock.calls[1][1]).toMatchObject({
      npo_id: npo.id,
      status: 503,
    });
  });

  test("a healthy answer reports nothing", async () => {
    const { npo } = await hosted_npo();
    expect((await ask(npo.id)).status).toBe(200);
    expect(report_error).not.toHaveBeenCalled();
  });
});

describe("what comes back from the site", () => {
  test("keeps its status, content type and retry-after, and drops its cookies and cache headers", async () => {
    const { npo } = await hosted_npo();
    fetch_mock.mockResolvedValueOnce(
      new Response("{}", {
        status: 429,
        headers: {
          "content-type": "application/problem+json",
          "retry-after": "7",
          "set-cookie": "sid=1",
          "cache-control": "public, max-age=60",
        },
      })
    );

    const res = (await forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns"),
      npo.id
    )) as Response;

    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("7");
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("a host's html error page is a plain 502, a json 5xx passes as sent", async () => {
    const { npo } = await hosted_npo();
    fetch_mock.mockResolvedValueOnce(
      new Response("<html>bad gateway</html>", {
        status: 502,
        headers: { "content-type": "text/html" },
      })
    );
    const html = (await forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns"),
      npo.id
    )) as Response;
    expect(html.status).toBe(502);
    expect((await html.json()).code).toBe("site_unavailable");

    fetch_mock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "internal_error" }), {
        status: 500,
        headers: { "content-type": "application/problem+json" },
      })
    );
    const json = (await forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns"),
      npo.id
    )) as Response;
    expect(json.status).toBe(500);
    expect((await json.json()).code).toBe("internal_error");
  });

  test("a site that cannot be reached is a plain 502", async () => {
    const { npo } = await hosted_npo();
    fetch_mock.mockRejectedValueOnce(new TypeError("fetch failed"));

    const res = (await forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns"),
      npo.id
    )) as Response;

    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("site_unavailable");
  });
});

describe("a live site without a connector key", () => {
  test("is answered plainly, the detail tells staff to provision the site again, and nothing is sent", async () => {
    const { npo } = await hosted_npo();
    await update_site(as_db(t.db), npo.id, { connector_key_sealed: null });

    const res = (await forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns"),
      npo.id
    )) as Response;

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("site_unavailable");
    expect(body.detail).toContain(
      "Better Giving staff must provision the site again"
    );
    expect(fetch_mock).not.toHaveBeenCalled();
  });
});

describe("a hosted nonprofit whose site is not ready", () => {
  test.each(["requested", "creating", "paused", "failed"] as const)(
    "%s is answered plainly and nothing is sent",
    async (state) => {
      const { npo } = await hosted_npo();
      await update_site(as_db(t.db), npo.id, { state });

      const res = (await open_key(
        as_db(t.db),
        req("/connector/v1/campaigns", {
          method: "POST",
          body: "{}",
          headers: { authorization: "Bearer cnk_platform_key" },
        })
      )) as Response;

      expect(res.status).toBe(503);
      expect((await res.json()).code).toBe("site_unavailable");
      expect(fetch_mock).not.toHaveBeenCalled();
    }
  );

  test("a live site not yet ready is the same answer", async () => {
    const { npo } = await hosted_npo();
    await update_site(as_db(t.db), npo.id, { ready_at: null });

    const res = (await forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns"),
      npo.id
    )) as Response;

    expect(res.status).toBe(503);
    expect(fetch_mock).not.toHaveBeenCalled();
  });
});

describe("a nonprofit with no site", () => {
  test("is served by Platform: the key comes back and nothing is sent", async () => {
    const npo = (await seed_npo(t.db, { slug: "plain", name: "Plain" }))!;
    gate.npo_id = npo.id;
    expect(await get_site(as_db(t.db), npo.id)).toBeNull();

    const res = await open_key(
      as_db(t.db),
      req("/connector/v1/campaigns", {
        headers: { authorization: "Bearer cnk_platform_key" },
      })
    );

    expect(res).toEqual({ id: "k1", npo_id: npo.id, allowed_by: "u1" });
    expect(fetch_mock).not.toHaveBeenCalled();
  });
});

describe("TENANT_INGRESS Service Binding", () => {
  test("routes connector calls over TENANT_INGRESS when bound instead of global fetch", async () => {
    const { npo, key } = await hosted_npo();
    const ingress = {
      fetch: vi.fn(async () => Response.json({ items: ["via-binding"] })),
    };
    (worker_env as Record<string, unknown>).TENANT_INGRESS = ingress;

    const res = (await forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns?limit=5"),
      npo.id
    )) as Response;

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: ["via-binding"] });
    expect(fetch_mock).not.toHaveBeenCalled();
    expect(ingress.fetch).toHaveBeenCalledOnce();
    const [url, init] = ingress.fetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      "https://hope-water.better.giving/connector/v1/campaigns?limit=5"
    );
    expect((init.headers as Headers).get("authorization")).toBe(
      `Bearer ${key}`
    );
  });

  test("preserves 503 Retry-After when TenantIngress answers held for migration", async () => {
    const { npo } = await hosted_npo();
    const ingress = {
      fetch: vi.fn(
        async () =>
          new Response("This site is being updated. Try again in a moment.", {
            status: 503,
            headers: {
              "content-type": "text/plain",
              "cache-control": "no-store",
              "retry-after": "30",
            },
          })
      ),
    };
    (worker_env as Record<string, unknown>).TENANT_INGRESS = ingress;

    const res = (await forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns"),
      npo.id
    )) as Response;

    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("30");
    expect(await res.json()).toMatchObject({ code: "site_unavailable" });
    expect(report_error).not.toHaveBeenCalled();
  });

  test("maps 503 without retry-after and TenantIngress rejection to 502 site_unavailable", async () => {
    const { npo } = await hosted_npo();
    (worker_env as Record<string, unknown>).TENANT_INGRESS = {
      fetch: vi.fn(
        async () =>
          new Response("upstream unavailable", {
            status: 503,
            headers: { "content-type": "text/plain" },
          })
      ),
    };

    const res_503 = (await forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns"),
      npo.id
    )) as Response;
    expect(res_503.status).toBe(502);
    expect(await res_503.json()).toMatchObject({ code: "site_unavailable" });
    expect(report_error).toHaveBeenCalledTimes(1);

    report_error.mockClear();
    (worker_env as Record<string, unknown>).TENANT_INGRESS = {
      fetch: vi.fn(async () => {
        throw new DOMException("timed out", "TimeoutError");
      }),
    };

    const res_err = (await forward_if_hosted(
      as_db(t.db),
      req("/connector/v1/campaigns"),
      npo.id
    )) as Response;
    expect(res_err.status).toBe(502);
    expect(await res_err.json()).toMatchObject({ code: "site_unavailable" });
  });
});

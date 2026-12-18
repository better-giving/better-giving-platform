import { RouterContextProvider } from "react-router";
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
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import type { IFetcherBinding } from "$/cloudflare";
import type { TestDb } from "$/pg/test-utils/pglite";

const store = vi.hoisted(() => ({ current: null as TestDb | null }));
const report_error = vi.hoisted(() => vi.fn());
const binding = vi.hoisted(() => ({
  current: undefined as IFetcherBinding | undefined,
}));
const env_hosting = vi.hoisted(() => ({
  url: "https://registry.test" as string | undefined,
  token: "test-only" as string | undefined,
}));
vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        return Reflect.get(store.current!.db, prop);
      },
    }
  ),
}));
vi.mock("#/errors/report", () => ({ report_error }));
vi.mock("$/cloudflare", async (original) => ({
  ...(await original<typeof import("$/cloudflare")>()),
  worker_bindings: () =>
    binding.current ? { HOSTING_CONTROL: binding.current } : undefined,
}));
vi.mock("$/env", async (original) => ({
  ...(await original<typeof import("$/env")>()),
  hosting: env_hosting,
}));
const { partner_internal_npo_context } = await import("$/cloudflare");
const { HOSTING_CONTROL_ORIGIN } = await import("$/hosting/client");
const { create_test_db } = await import("$/pg/test-utils/pglite");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { mint_key } = await import("$/partner/keys");
const { action, loader } =
  await import("./api.partner.v1.notification-address");
const relay = vi.fn<typeof fetch>();
const seed = async (label: string) => {
  const db = store.current!.db;
  const staff = (await seed_user(db, label + "@example.org"))!;
  const npo = (await seed_npo(db, {
    registration_number: label,
    name: label,
  }))!;
  const mint = () =>
    mint_key(db as unknown as Parameters<typeof mint_key>[0], {
      npo_id: npo.id,
      minted_by: staff.id,
    });
  const key = await mint();
  await db
    .insert(hosted_sites)
    .values({ npo_id: npo.id, label, partner_key_id: key.id, state: "live" });
  return { npo_id: npo.id, token: key.key, mint };
};
let first: Awaited<ReturnType<typeof seed>>;
let second: typeof first;
let binding_site: { npo_id: number; label: string };
let failed_site: { npo_id: number; label: string };
let unhosted_npo_id: number;
beforeAll(async () => {
  store.current = await create_test_db();
  first = await seed("first");
  second = await seed("second");
  const db = store.current.db;
  const bound_npo = (await seed_npo(db, {
    registration_number: "bound-site",
    name: "bound-site",
  }))!;
  await db
    .insert(hosted_sites)
    .values({ npo_id: bound_npo.id, label: "bound-site", state: "live" });
  binding_site = { npo_id: bound_npo.id, label: "bound-site" };
  const failed_npo = (await seed_npo(db, {
    registration_number: "failed-site",
    name: "failed-site",
  }))!;
  await db
    .insert(hosted_sites)
    .values({ npo_id: failed_npo.id, label: "failed-site", state: "failed" });
  failed_site = { npo_id: failed_npo.id, label: "failed-site" };
  const plain_npo = (await seed_npo(db, {
    registration_number: "plain-npo",
    name: "plain-npo",
  }))!;
  unhosted_npo_id = plain_npo.id;
}, 30000);
afterAll(async () => {
  await store.current?.client.close();
});
beforeEach(() => {
  binding.current = undefined;
  env_hosting.url = "https://registry.test";
  env_hosting.token = "test-only";
  relay.mockReset().mockImplementation(async () => new Response(null));
  report_error.mockReset();
  vi.stubGlobal("fetch", relay);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function put(
  token: string | null,
  body: unknown,
  key = "notification-address-7",
  context?: RouterContextProvider
) {
  return action({
    request: new Request(
      "https://app.test/api/partner/v1/notification-address",
      {
        method: "PUT",
        headers: {
          ...(token ? { authorization: "Bearer " + token } : {}),
          "idempotency-key": key,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }
    ),
    context,
  } as never);
}
const address = { version: 7, email: "Ops@example.org" };
describe("PUT /api/partner/v1/notification-address", () => {
  test("accepts PartnerInternal Service Binding auth without partner_key_id and relays over HOSTING_CONTROL", async () => {
    const control = {
      fetch: vi.fn<IFetcherBinding["fetch"]>(async () => new Response(null)),
    };
    binding.current = control;
    const ctx = new RouterContextProvider();
    ctx.set(partner_internal_npo_context, binding_site.npo_id);

    const res = await put(null, address, "notification-address-7", ctx);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
    expect(relay).not.toHaveBeenCalled();
    expect(control.fetch).toHaveBeenCalledWith(
      `${HOSTING_CONTROL_ORIGIN}/v1/tenants/${binding_site.label}/notification-address`,
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify(address),
        headers: expect.objectContaining({
          "idempotency-key": "notification-address-7",
        }),
      })
    );
    const sent_headers = control.fetch.mock.calls[0]?.[1]?.headers as Record<
      string,
      string
    >;
    expect(sent_headers.authorization).toBeUndefined();

    const unhosted_ctx = new RouterContextProvider();
    unhosted_ctx.set(partner_internal_npo_context, unhosted_npo_id);
    expect(
      (await put(null, address, "notification-address-7", unhosted_ctx)).status
    ).toBe(401);
    const failed_ctx = new RouterContextProvider();
    failed_ctx.set(partner_internal_npo_context, failed_site.npo_id);
    expect(
      (await put(null, address, "notification-address-7", failed_ctx)).status
    ).toBe(401);
    expect(control.fetch).toHaveBeenCalledTimes(1);
  });

  test("returns 503 when hosting is off and 422 on malformed JSON without reporting", async () => {
    env_hosting.url = undefined;
    env_hosting.token = undefined;
    const off = await put(first.token, address);
    expect(off.status).toBe(503);
    expect(off.headers.get("retry-after")).toBe("60");

    env_hosting.url = "https://registry.test";
    env_hosting.token = "test-only";
    const bad_json = await action({
      request: new Request(
        "https://app.test/api/partner/v1/notification-address",
        {
          method: "PUT",
          headers: {
            authorization: "Bearer " + first.token,
            "idempotency-key": "notification-address-7",
            "content-type": "application/json",
          },
          body: "{not-json",
        }
      ),
    } as never);
    expect(bad_json.status).toBe(422);
    expect(relay).not.toHaveBeenCalled();
    expect(report_error).not.toHaveBeenCalled();
  });

  test("rejects non-PUT methods with 404 not_found", async () => {
    const get_res = await loader({
      request: new Request(
        "https://app.test/api/partner/v1/notification-address",
        { method: "GET" }
      ),
    } as never);
    expect(get_res.status).toBe(404);
    const post_res = await action({
      request: new Request(
        "https://app.test/api/partner/v1/notification-address",
        { method: "POST" }
      ),
    } as never);
    expect(post_res.status).toBe(404);
    expect(relay).not.toHaveBeenCalled();
  });
  test("waits for an empty registry 200, preserving case, version and key", async () => {
    let answer!: (res: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    let started!: () => void;
    const sent = new Promise<void>((resolve) => {
      started = resolve;
    });
    relay.mockImplementationOnce(() => {
      started();
      return pending;
    });
    const request = put(first.token, {
      ...address,
      email: "  Ops@example.org ",
    });
    await sent;
    expect(
      await Promise.race([
        request.then(() => "early"),
        new Promise<string>((resolve) =>
          setTimeout(() => resolve("waiting"), 0)
        ),
      ])
    ).toBe("waiting");
    expect(relay).toHaveBeenCalledWith(
      "https://registry.test/v1/tenants/first/notification-address",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify(address),
        headers: expect.objectContaining({
          "idempotency-key": "notification-address-7",
        }),
      })
    );
    answer(new Response(null));
    const res = await request;
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
  test("a clear and a retry use the second site's own path and identical body", async () => {
    const clear = { version: 7, email: null };
    relay.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    expect((await put(second.token, clear)).status).toBe(504);
    expect((await put(second.token, clear)).status).toBe(200);
    for (const [url, init] of relay.mock.calls) {
      expect(url).toBe(
        "https://registry.test/v1/tenants/second/notification-address"
      );
      expect(init?.body).toBe(JSON.stringify(clear));
      expect(new Headers(init?.headers).get("idempotency-key")).toBe(
        "notification-address-7"
      );
    }
  });
  test("rejects other identities, additional fields and invalid values before relay", async () => {
    expect((await put("invalid", address)).status).toBe(401);
    expect((await put((await first.mint()).key, address)).status).toBe(401);
    for (const bad of [
      { ...address, label: "second" },
      { ...address, version: 0 },
      { ...address, version: 1.5 },
      { ...address, version: 2 ** 53 },
      { version: 7 },
      { ...address, email: " " },
      { ...address, email: "a@localhost" },
      { ...address, email: "a".repeat(247) + "@example.org" },
    ]) {
      expect((await put(first.token, bad)).status).toBe(422);
    }
    expect((await put(first.token, address, "")).status).toBe(400);
    expect(
      (await put(first.token, address, "notification-address-6")).status
    ).toBe(409);
    expect(relay).not.toHaveBeenCalled();
  });
  test.each([
    [200, 502],
    [204, 502],
    [401, 502],
    [409, 409],
    [422, 422],
    [429, 429],
    [500, 503],
  ])(
    "maps registry status %i without propagating the address",
    async (status, expected) => {
      relay.mockResolvedValueOnce(
        new Response(
          status === 204 ? null : JSON.stringify({ detail: address.email }),
          { status }
        )
      );
      const res = await put(first.token, address);
      expect(res.status).toBe(expected);
      const text = await res.text();
      expect(text).not.toContain(address.email);
      if (status === 409) expect(text).toContain("idempotency_conflict");
      if (status === 429 || expected === 503) {
        expect(res.headers.get("retry-after")).toBe("60");
      }
      expect(report_error).not.toHaveBeenCalled();
    }
  );
});

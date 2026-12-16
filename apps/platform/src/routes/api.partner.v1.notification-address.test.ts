import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import type { TestDb } from "$/pg/test-utils/pglite";

const store = vi.hoisted(() => ({ current: null as TestDb | null }));
const report_error = vi.hoisted(() => vi.fn());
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
vi.mock("$/env", async (original) => ({
  ...(await original<typeof import("$/env")>()),
  hosting: { url: "https://registry.test", token: "test-only" },
}));
const { create_test_db } = await import("$/pg/test-utils/pglite");
const { hosted_sites } = await import("$/pg/schema/hosted-sites");
const { mint_key } = await import("$/partner/keys");
const { action } = await import("./api.partner.v1.notification-address");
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
  return { token: key.key, mint };
};
let first: Awaited<ReturnType<typeof seed>>;
let second: typeof first;
beforeAll(async () => {
  store.current = await create_test_db();
  first = await seed("first");
  second = await seed("second");
}, 30000);
afterAll(async () => {
  await store.current?.client.close();
});
beforeEach(() => {
  relay.mockReset().mockImplementation(async () => new Response(null));
  report_error.mockReset();
  vi.stubGlobal("fetch", relay);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function put(token: string, body: unknown, key = "notification-address-7") {
  return action({
    request: new Request(
      "https://app.test/api/partner/v1/notification-address",
      {
        method: "PUT",
        headers: {
          authorization: "Bearer " + token,
          "idempotency-key": key,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }
    ),
  } as never);
}
const address = { version: 7, email: "Ops@example.org" };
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
  const request = put(first.token, { ...address, email: "  Ops@example.org " });
  expect(
    await Promise.race([sent.then(() => "sent"), request.then(() => "early")])
  ).toBe("sent");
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
  [201, 502],
  [202, 502],
  [204, 502],
  [401, 502],
  [404, 502],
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
    expect(report_error).not.toHaveBeenCalled();
  }
);

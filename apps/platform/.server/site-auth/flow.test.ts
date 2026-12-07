import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import * as jose from "jose";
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
import { seed_npo } from "#/__tests__/fixtures/funds";
import { is_site_page, landing_of, next_of } from "@/site-pages";
import { stored_client } from "../hosting/platform-client";
import { put_members } from "../partner/members";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites, site_sessions } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import { partner_members } from "../pg/schema/partner";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";
import { begin_sign_in, finish_sign_in, site_exists } from "./flow";
import {
  read_site_session,
  SITE_SESSION_COOKIE,
  SITE_SESSION_HOURS,
} from "./session";

const as_db = (x: unknown) => x as DbOrTx;
const BASE = "https://app.test";
const LABEL = "lantern-street";
const ORIGIN = `https://${LABEL}.better.giving`;
const CLIENT = { client_id: "bgp_test-client", client_secret: "bgcs_secret" };

let t: TestDb;
let npo_id: number;

beforeAll(async () => {
  t = await create_test_db();
}, 30_000);
afterAll(async () => {
  await t?.client.close();
});

beforeEach(async () => {
  await t.db.delete(site_sessions);
  await t.db.delete(partner_members);
  await t.db.delete(hosted_sites);
  await t.db.delete(npos);
  const npo = await seed_npo(t.db, {
    slug: "lantern",
    registration_number: "EIN-L",
  });
  npo_id = npo.id;
  await t.db.insert(hosted_sites).values({
    npo_id,
    label: LABEL,
    state: "live",
    ...stored_client(CLIENT),
  });
  await put_members(as_db(t.db), npo_id, 1, [
    { email: "ada@lantern.test", money: true },
    { email: "bo@lantern.test", money: false },
  ]);
});

/** a stand-in for the site's sign-in: discovery, token endpoint and JWKS, with
 * what it signs in the test's hands */
interface IProvider {
  claims: Record<string, unknown>;
  /** sign with another key than the published one */
  rogue_key?: boolean;
  discovery?: Record<string, unknown>;
  seen: { authorize?: URL; token_body?: URLSearchParams; token_auth?: string };
  fetch: typeof fetch;
}

async function provider(over: Partial<IProvider> = {}): Promise<IProvider> {
  const { publicKey, privateKey } = await jose.generateKeyPair("ES256");
  const other = await jose.generateKeyPair("ES256");
  const jwk = { ...(await jose.exportJWK(publicKey)), kid: "k1", alg: "ES256" };
  const p: IProvider = {
    claims: {},
    seen: {},
    fetch: async () => new Response("", { status: 500 }),
    ...over,
  };
  p.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${ORIGIN}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: ORIGIN,
        authorization_endpoint: `${ORIGIN}/oauth/authorize`,
        token_endpoint: `${ORIGIN}/oauth/token`,
        jwks_uri: `${ORIGIN}/oauth/jwks`,
        code_challenge_methods_supported: ["S256"],
        ...p.discovery,
      });
    }
    if (url === `${ORIGIN}/oauth/jwks`) return Response.json({ keys: [jwk] });
    if (url === `${ORIGIN}/oauth/token`) {
      const body = new URLSearchParams(String(init?.body));
      p.seen.token_body = body;
      p.seen.token_auth = new Headers(init?.headers).get("authorization") ?? "";
      const challenge = p.seen.authorize?.searchParams.get("code_challenge");
      const verifier = body.get("code_verifier") ?? "";
      const ok =
        createHash("sha256").update(verifier).digest("base64url") === challenge;
      if (!ok || body.get("code") !== "the-code") {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      const jwt = await new jose.SignJWT({
        email: "ada@lantern.test",
        email_verified: true,
        name: "Ada",
        nonce: p.seen.authorize?.searchParams.get("nonce"),
        ...p.claims,
      })
        .setProtectedHeader({ alg: "ES256", kid: "k1" })
        .setIssuer(ORIGIN)
        .setAudience(CLIENT.client_id)
        .setSubject("u-1")
        .setIssuedAt()
        .setExpirationTime("10m")
        .sign(p.rogue_key ? other.privateKey : privateKey);
      return Response.json({
        id_token: jwt,
        access_token: "x",
        token_type: "Bearer",
      });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
  return p;
}

const deps = (p: IProvider, now?: Date) => ({
  db: as_db(t.db),
  base_url: BASE,
  fetch: p.fetch,
  now,
});

/** goes to the site and comes back: the callback request the browser makes */
async function go(
  p: IProvider,
  opts: {
    next?: string | null;
    tweak?: (cb: URL) => void;
    now?: Date;
    cookie?: string | null;
  } = {}
) {
  const begun = await begin_sign_in(deps(p, opts.now), {
    label: LABEL,
    next: opts.next ?? null,
    url: new URL(`${BASE}/auth/site/${LABEL}`),
  });
  if (begun.kind !== "redirect") throw new Error(`begin: ${begun.kind}`);
  p.seen.authorize = new URL(begun.to);
  const cb = new URL(`${BASE}/auth/site/callback`);
  cb.searchParams.set("code", "the-code");
  cb.searchParams.set("state", p.seen.authorize.searchParams.get("state")!);
  opts.tweak?.(cb);
  const cookie =
    opts.cookie === undefined ? begun.cookie.split(";")[0] : opts.cookie;
  const done = await finish_sign_in(
    deps(p, opts.now),
    new Request(cb, { headers: cookie ? { cookie } : {} })
  );
  return { begun, done, authorize: p.seen.authorize };
}

describe("the way out to the site", () => {
  test("asks the site's sign-in with PKCE S256, state, a nonce, the three scopes and the exact redirect uri", async () => {
    const p = await provider();
    const { authorize } = await go(p);
    const q = authorize.searchParams;
    expect(`${authorize.origin}${authorize.pathname}`).toBe(
      `${ORIGIN}/oauth/authorize`
    );
    expect(q.get("response_type")).toBe("code");
    expect(q.get("client_id")).toBe(CLIENT.client_id);
    expect(q.get("redirect_uri")).toBe(`${BASE}/auth/site/callback`);
    expect(q.get("scope")).toBe("openid email profile");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get("state")).toBeTruthy();
    expect(q.get("nonce")).toBeTruthy();
  });

  test("a flow cookie is HttpOnly, scoped to the auth path, and holds nothing readable", async () => {
    const p = await provider();
    const { begun } = await go(p);
    expect(begun.cookie).toContain("HttpOnly");
    expect(begun.cookie).toContain("Path=/auth/site");
    expect(begun.cookie).toContain("Secure");
    expect(begun.cookie).not.toContain(
      p.seen.authorize!.searchParams.get("state")!
    );
  });

  test("no site at that address, a site not live, and an unreachable one", async () => {
    const p = await provider();
    expect(
      (
        await begin_sign_in(deps(p), {
          label: "nope-site",
          next: null,
          url: new URL(BASE),
        })
      ).kind
    ).toBe("no_site");
    await t.db
      .update(hosted_sites)
      .set({ state: "paused" })
      .where(eq(hosted_sites.npo_id, npo_id));
    expect(await site_exists(as_db(t.db), LABEL)).toBeNull();
    await t.db
      .update(hosted_sites)
      .set({ state: "live" })
      .where(eq(hosted_sites.npo_id, npo_id));
    expect(await site_exists(as_db(t.db), ` ${LABEL.toUpperCase()} `)).toBe(
      LABEL
    );

    const down = await provider();
    down.fetch = (async () => {
      throw new Error("down");
    }) as typeof fetch;
    expect(
      (
        await begin_sign_in(deps(down), {
          label: LABEL,
          next: null,
          url: new URL(BASE),
        })
      ).kind
    ).toBe("failed");
  });

  test("a client secret that cannot be opened is no client: no site to sign in to", async () => {
    await t.db
      .update(hosted_sites)
      .set({ platform_client_secret_sealed: "not-a-sealed-secret" })
      .where(eq(hosted_sites.npo_id, npo_id));
    const p = await provider();
    expect(await site_exists(as_db(t.db), LABEL)).toBeNull();
    expect(
      (
        await begin_sign_in(deps(p), {
          label: LABEL,
          next: null,
          url: new URL(BASE),
        })
      ).kind
    ).toBe("no_site");
  });

  test("a site that does not do S256, claims another issuer, or points its endpoints elsewhere is refused", async () => {
    for (const discovery of [
      { code_challenge_methods_supported: ["plain"] },
      { issuer: "https://evil.example" },
      { token_endpoint: "https://evil.example/token" },
      { jwks_uri: `${ORIGIN}.evil.example/jwks` },
    ]) {
      const p = await provider({ discovery });
      expect(
        (
          await begin_sign_in(deps(p), {
            label: LABEL,
            next: null,
            url: new URL(BASE),
          })
        ).kind
      ).toBe("failed");
    }
  });
});

describe("the way back", () => {
  test("a good login on the list with money access gets a session and lands on the nonprofit's landing", async () => {
    const p = await provider();
    const { done } = await go(p);
    expect(done.kind).toBe("signed_in");
    if (done.kind !== "signed_in") return;
    expect(done.to).toBe(landing_of(npo_id));
    const session = done.cookies.find((c) =>
      c.startsWith(`${SITE_SESSION_COOKIE}=`)
    )!;
    expect(session).toContain("HttpOnly");
    expect(session).toContain("Secure");
    // the code is traded with PKCE, the exact redirect uri and the client secret
    expect(p.seen.token_body?.get("redirect_uri")).toBe(
      `${BASE}/auth/site/callback`
    );
    expect(p.seen.token_body?.get("code_verifier")).toBeTruthy();
    expect(p.seen.token_auth).toBe(
      `Basic ${Buffer.from(`${CLIENT.client_id}:${CLIENT.client_secret}`).toString("base64")}`
    );
    const read = await read_site_session(
      as_db(t.db),
      new Request(BASE, { headers: { cookie: session.split(";")[0] } })
    );
    expect(read).toMatchObject({ npo_id, email: "ada@lantern.test" });
  });

  test("`next` inside the allowed pages is kept", async () => {
    const p = await provider();
    const { done } = await go(p, {
      next: `/admin/${npo_id}/dashboard/payouts`,
    });
    expect(done.kind === "signed_in" && done.to).toBe(
      `/admin/${npo_id}/dashboard/payouts`
    );
  });

  test("a wrong state is refused", async () => {
    const p = await provider();
    const { done } = await go(p, {
      tweak: (cb) => cb.searchParams.set("state", "forged"),
    });
    expect(done.kind).toBe("failed");
  });

  test("no flow cookie, or an expired one, or a code with no state, is refused", async () => {
    const p = await provider();
    expect((await go(p, { cookie: null })).done.kind).toBe("failed");
    expect((await go(p, { cookie: `bg_site_flow=garbage` })).done.kind).toBe(
      "failed"
    );
    const late = new Date(Date.now() + 605_000);
    const begun = await begin_sign_in(deps(p), {
      label: LABEL,
      next: null,
      url: new URL(BASE),
    });
    if (begun.kind !== "redirect") throw new Error("begin");
    p.seen.authorize = new URL(begun.to);
    const cb = new URL(`${BASE}/auth/site/callback?code=the-code`);
    cb.searchParams.set("state", p.seen.authorize.searchParams.get("state")!);
    const request = () =>
      new Request(cb, { headers: { cookie: begun.cookie.split(";")[0] } });
    // control: the same callback inside the ten minutes signs in
    expect((await finish_sign_in(deps(p), request())).kind).toBe("signed_in");
    expect((await finish_sign_in(deps(p, late), request())).kind).toBe(
      "failed"
    );
  });

  test("a token without exp, iat or sub is refused", async () => {
    const { publicKey, privateKey } = await jose.generateKeyPair("ES256");
    const jwk = {
      ...(await jose.exportJWK(publicKey)),
      kid: "k1",
      alg: "ES256",
    };
    for (const omit of ["exp", "iat", "sub"] as const) {
      const p = await provider();
      const base = p.fetch;
      p.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === `${ORIGIN}/oauth/jwks`)
          return Response.json({ keys: [jwk] });
        if (url === `${ORIGIN}/oauth/token`) {
          const jwt = new jose.SignJWT({
            email: "ada@lantern.test",
            email_verified: true,
            nonce: p.seen.authorize!.searchParams.get("nonce"),
          })
            .setProtectedHeader({ alg: "ES256", kid: "k1" })
            .setIssuer(ORIGIN)
            .setAudience(CLIENT.client_id);
          if (omit !== "sub") jwt.setSubject("u-1");
          if (omit !== "iat") jwt.setIssuedAt();
          if (omit !== "exp") jwt.setExpirationTime("10m");
          return Response.json({ id_token: await jwt.sign(privateKey) });
        }
        return base(input, init);
      }) as typeof fetch;
      expect((await go(p)).done.kind, omit).toBe("failed");
    }
  });

  test("the site answering with an error is refused", async () => {
    const p = await provider();
    const { done } = await go(p, {
      tweak: (cb) => cb.searchParams.set("error", "access_denied"),
    });
    expect(done.kind).toBe("failed");
  });

  test("a verifier that does not match the challenge, so no tokens, is refused", async () => {
    const p = await provider();
    p.seen.authorize = undefined;
    const { done } = await go(p, {
      tweak: (cb) => cb.searchParams.set("code", "wrong-code"),
    });
    expect(done.kind).toBe("failed");
  });

  test.each([
    ["the wrong nonce", { nonce: "other" }],
    ["an unverified email", { email_verified: false }],
    ["no email_verified at all", { email_verified: undefined }],
    ["no email", { email: undefined }],
    ["a string email_verified", { email_verified: "true" }],
  ])("%s is refused", async (_, claims) => {
    const p = await provider({ claims });
    const { done } = await go(p);
    expect(done.kind).toBe("failed");
    expect(await t.db.select().from(site_sessions)).toHaveLength(0);
  });

  test("a token signed by another key is refused", async () => {
    const p = await provider({ rogue_key: true });
    expect((await go(p)).done.kind).toBe("failed");
  });

  test("a token for another audience, another issuer or past its expiry is refused", async () => {
    // the provider signs aud and iss itself; sign here with a bad one
    const { publicKey, privateKey } = await jose.generateKeyPair("ES256");
    const jwk = {
      ...(await jose.exportJWK(publicKey)),
      kid: "k1",
      alg: "ES256",
    };
    const bad = async (build: (j: jose.SignJWT) => jose.SignJWT) => {
      const p = await provider();
      const base = p.fetch;
      p.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === `${ORIGIN}/oauth/jwks`)
          return Response.json({ keys: [jwk] });
        if (url === `${ORIGIN}/oauth/token`) {
          const nonce = p.seen.authorize!.searchParams.get("nonce")!;
          const jwt = await build(
            new jose.SignJWT({
              email: "ada@lantern.test",
              email_verified: true,
              nonce,
            })
          )
            .setProtectedHeader({ alg: "ES256", kid: "k1" })
            .sign(privateKey);
          return Response.json({ id_token: jwt });
        }
        return base(input, init);
      }) as typeof fetch;
      return (await go(p)).done.kind;
    };
    expect(
      await bad((j) =>
        j
          .setIssuer(ORIGIN)
          .setAudience("someone-else")
          .setIssuedAt()
          .setExpirationTime("10m")
      )
    ).toBe("failed");
    expect(
      await bad((j) =>
        j
          .setIssuer("https://other.better.giving")
          .setAudience(CLIENT.client_id)
          .setIssuedAt()
          .setExpirationTime("10m")
      )
    ).toBe("failed");
    expect(
      await bad((j) =>
        j
          .setIssuer(ORIGIN)
          .setAudience(CLIENT.client_id)
          .setIssuedAt(1)
          .setExpirationTime(60)
      )
    ).toBe("failed");
  });

  test("a person not on the list is sent back as not on the team, with no session", async () => {
    const p = await provider({ claims: { email: "stranger@else.test" } });
    const { done } = await go(p);
    expect(done).toMatchObject({
      kind: "denied",
      reason: "not_on_team",
      label: LABEL,
    });
    expect(await t.db.select().from(site_sessions)).toHaveLength(0);
  });

  test("a person on the list with money access off is sent back as no money access", async () => {
    const p = await provider({ claims: { email: "Bo@Lantern.test" } });
    const { done } = await go(p);
    expect(done).toMatchObject({ kind: "denied", reason: "no_money" });
    expect(await t.db.select().from(site_sessions)).toHaveLength(0);
  });

  test("before the site has sent a list nobody is admitted", async () => {
    await t.db.delete(partner_members);
    const p = await provider();
    expect((await go(p)).done).toMatchObject({
      kind: "denied",
      reason: "not_on_team",
    });
  });
});

describe("`next`", () => {
  test.each([
    "https://evil.example/admin/1/dashboard",
    "//evil.example",
    "/\\evil.example",
    "/dashboard",
    "/admin/999999/dashboard",
    "/admin/ID/members",
    "/admin/ID/dashboardx",
    "/admin/ID/dashboard/../members",
    "/admin/ID/campaigns",
    "javascript:alert(1)",
    "/admin/ID\n/dashboard",
    "",
  ])("%s lands on the landing", (raw) => {
    expect(next_of(7, raw.replace("ID", "7"))).toBe(landing_of(7));
  });

  test.each([
    "/admin/7/dashboard",
    "/admin/7/dashboard/payouts",
    "/admin/7/savings",
    "/admin/7/investments/deposit",
    "/admin/7/banking/new",
    "/admin/7/referrals",
  ])("%s is allowed", (raw) => {
    expect(is_site_page(7, raw)).toBe(true);
    expect(next_of(7, raw)).toBe(raw);
  });

  test("a query rides along on an allowed page", () => {
    expect(next_of(7, "/admin/7/dashboard/payouts?page=2")).toBe(
      "/admin/7/dashboard/payouts?page=2"
    );
  });
});

describe("the session", () => {
  const cookie_of = (done: Awaited<ReturnType<typeof go>>["done"]) => {
    if (done.kind !== "signed_in") throw new Error(done.kind);
    return done.cookies
      .find((c) => c.startsWith(`${SITE_SESSION_COOKIE}=`))!
      .split(";")[0];
  };
  const read = (cookie: string, now?: Date) =>
    read_site_session(
      as_db(t.db),
      new Request(BASE, { headers: { cookie } }),
      now
    );

  test("lasts twelve hours and no longer", async () => {
    const p = await provider();
    const start = new Date();
    const cookie = cookie_of((await go(p, { now: start })).done);
    const at = (h: number) => new Date(start.getTime() + h * 3_600_000);
    expect(SITE_SESSION_HOURS).toBe(12);
    expect(await read(cookie, at(11.9))).not.toBeNull();
    expect(await read(cookie, at(12.01))).toBeNull();
  });

  test("ends on the next request once the list drops the person, or turns money access off", async () => {
    const p = await provider();
    const cookie = cookie_of((await go(p)).done);
    expect(await read(cookie)).not.toBeNull();

    await put_members(as_db(t.db), npo_id, 2, [
      { email: "ada@lantern.test", money: false },
    ]);
    expect(await read(cookie)).toBeNull();
    expect(await t.db.select().from(site_sessions)).toHaveLength(0);
    // and it stays gone when the access comes back
    await put_members(as_db(t.db), npo_id, 3, [
      { email: "ada@lantern.test", money: true },
    ]);
    expect(await read(cookie)).toBeNull();
  });

  test("ends on the next request once the list drops the person", async () => {
    const p = await provider();
    const cookie = cookie_of((await go(p)).done);
    await put_members(as_db(t.db), npo_id, 2, [
      { email: "someone@else.test", money: true },
    ]);
    expect(await read(cookie)).toBeNull();
    expect(await t.db.select().from(site_sessions)).toHaveLength(0);
  });

  test("a made-up cookie, and the row's own id, are no session", async () => {
    const p = await provider();
    const cookie = cookie_of((await go(p)).done);
    expect(await read(`${SITE_SESSION_COOKIE}=nope`)).toBeNull();
    const [row] = await t.db.select().from(site_sessions);
    expect(await read(`${SITE_SESSION_COOKIE}=${row.id}`)).toBeNull();
    expect(cookie).not.toContain(row.id);
  });

  test("only the hash of the token is stored", async () => {
    const p = await provider();
    const cookie = cookie_of((await go(p)).done);
    const token = cookie.split("=")[1];
    const rows = await t.db.select().from(site_sessions);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(rows[0].id).toBe(createHash("sha256").update(token).digest("hex"));
  });

  test("a site that is paused, failed or being repaired shuts the door only while it is not live", async () => {
    const p = await provider();
    const cookie = cookie_of((await go(p)).done);
    expect(await read(cookie)).not.toBeNull();
    for (const state of ["paused", "failed", "creating"] as const) {
      await t.db
        .update(hosted_sites)
        .set({ state })
        .where(eq(hosted_sites.npo_id, npo_id));
      expect(await read(cookie), state).toBeNull();
    }
    await t.db
      .update(hosted_sites)
      .set({ state: "live" })
      .where(eq(hosted_sites.npo_id, npo_id));
    expect(await read(cookie)).not.toBeNull();
  });

  test("a person the list drops stays out when the site is live again", async () => {
    const p = await provider();
    const cookie = cookie_of((await go(p)).done);
    await put_members(as_db(t.db), npo_id, 2, [
      { email: "x@else.test", money: true },
    ]);
    expect(await read(cookie)).toBeNull();
    await put_members(as_db(t.db), npo_id, 3, [
      { email: "ada@lantern.test", money: true },
    ]);
    expect(await read(cookie)).toBeNull();
  });

  test("a site that is no longer hosted ends it", async () => {
    const p = await provider();
    const cookie = cookie_of((await go(p)).done);
    await t.db.delete(hosted_sites).where(eq(hosted_sites.npo_id, npo_id));
    expect(await read(cookie)).toBeNull();
  });
});

describe("a test site at its own origin", () => {
  const OVER = "https://demo.example.test";
  /** the site answers discovery at OVER only; asking ORIGIN is a failure */
  const site_at_over = (asked: string[]) =>
    (async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      if (url !== `${OVER}/.well-known/openid-configuration`) {
        return new Response("", { status: 404 });
      }
      return Response.json({
        issuer: OVER,
        authorization_endpoint: `${OVER}/oauth/authorize`,
        token_endpoint: `${OVER}/oauth/token`,
        jwks_uri: `${OVER}/oauth/jwks`,
        code_challenge_methods_supported: ["S256"],
      });
    }) as typeof fetch;
  const begin = (f: typeof fetch) =>
    begin_sign_in(
      { db: as_db(t.db), base_url: BASE, fetch: f },
      {
        label: LABEL,
        next: null,
        url: new URL(`${BASE}/auth/site/${LABEL}`),
      }
    );

  afterEach(() => vi.unstubAllEnvs());

  test("outside production the override is the site's origin, for discovery and its endpoints", async () => {
    vi.stubEnv("STAGE", "staging");
    vi.stubEnv(
      "HOSTED_SITE_ORIGIN_OVERRIDES",
      `other=https://x.test,${LABEL}=${OVER}`
    );
    const asked: string[] = [];
    const begun = await begin(site_at_over(asked));
    expect(asked).toEqual([`${OVER}/.well-known/openid-configuration`]);
    if (begun.kind !== "redirect") throw new Error(begun.kind);
    expect(new URL(begun.to).origin).toBe(OVER);
  });

  test("production ignores it, whatever it holds", async () => {
    vi.stubEnv("STAGE", "production");
    vi.stubEnv("HOSTED_SITE_ORIGIN_OVERRIDES", `${LABEL}=${OVER}`);
    const asked: string[] = [];
    const begun = await begin(site_at_over(asked));
    expect(asked).toEqual([`${ORIGIN}/.well-known/openid-configuration`]);
    expect(begun.kind).toBe("failed");
  });

  test.each([
    "garbage",
    `${LABEL}=not a url`,
    `${LABEL}=http://plain.test`,
    `=${OVER}`,
  ])("a malformed value (%s) is ignored", async (value) => {
    vi.stubEnv("STAGE", "staging");
    vi.stubEnv("HOSTED_SITE_ORIGIN_OVERRIDES", value);
    const asked: string[] = [];
    await begin(site_at_over(asked));
    expect(asked).toEqual([`${ORIGIN}/.well-known/openid-configuration`]);
  });
});

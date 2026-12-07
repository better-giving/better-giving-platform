import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const real = test_db.current?.db;
        if (!real) throw new Error("test_db not initialized");
        return (real as any)[prop];
      },
    }
  ),
}));

vi.mock("$/email", () => ({
  send_email: vi.fn(),
  sender: "test <test@test.com>",
}));

import { createHash, randomBytes } from "node:crypto";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { betterAuth } from "better-auth/minimal";
import { eq } from "drizzle-orm";
import { seed_npo } from "#/__tests__/fixtures/funds";
import { seed_password_user } from "#/__tests__/fixtures/password-user";
import { referral_id } from "#/helpers/referral";
import { safe_redirect } from "@/helpers/safe-redirect";
import { mint_site_client } from "$/hosting/oauth-client";
import { mint_key, revoke_key } from "$/partner/keys";
import * as schema from "$/pg/schema";
import { user as user_table } from "$/pg/schema/auth";
import { oauthAccessToken, oauthClient } from "$/pg/schema/oauth";
import { create_test_db } from "$/pg/test-utils/pglite";
import {
  hosted_authorize_gate,
  hosted_jwt,
  hosted_oauth_provider,
} from "./hosted-oidc";
import { auth_options, login_link_plugin } from "./options";

const BASE = "http://localhost:4200";
const ISSUER = `${BASE}/api/auth`;
const SECRET = "test-secret-at-least-32-characters-long!!";
const EMAIL = "jane@example.com";
const PASSWORD = "Test1234!@";
const KEY_ID = "partner-key-1";
const REDIRECT = "https://hope.better.giving/auth/better-giving/callback";

let auth: ReturnType<typeof make_auth>;
let client: { client_id: string; client_secret: string };

function make_auth(db: TestDb["db"]) {
  const deps = {
    send_login_link: async () => {},
    referral_id,
  };
  return betterAuth({
    ...auth_options(deps),
    plugins: [
      login_link_plugin(deps),
      hosted_jwt(ISSUER),
      hosted_oauth_provider(),
      hosted_authorize_gate(),
    ],
    secret: SECRET,
    baseURL: BASE,
    basePath: "/api/auth",
    database: drizzleAdapter(db, { provider: "pg", schema }),
  });
}

beforeAll(async () => {
  test_db.current = await create_test_db();
  auth = make_auth(test_db.current.db);
}, 30_000);

beforeEach(async () => {
  const db = test_db.current!.db;
  await db.delete(oauthClient);
  await db.delete(schema.session);
  await db.delete(schema.account);
  await db.delete(schema.verification);
  await db.delete(user_table);
  client = await mint_site_client(db, {
    key_id: KEY_ID,
    label: "hope",
    name: "Hope",
  });
});

const b64url = (b: Buffer) => b.toString("base64url");
const pkce = () => {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
};

const handle = (url: string, init: RequestInit = {}) =>
  auth.handler(new Request(url, { redirect: "manual", ...init }));

const authorize_url = (over: Record<string, string | null> = {}) => {
  const q = new URLSearchParams();
  const base: Record<string, string | null> = {
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    scope: "openid email profile",
    state: "st-1",
    code_challenge: pkce().challenge,
    code_challenge_method: "S256",
    ...over,
  };
  for (const [k, v] of Object.entries(base)) if (v !== null) q.set(k, v);
  return `${ISSUER}/oauth2/authorize?${q}`;
};

/** a verified person with a real session, as a `Cookie` header */
async function signed_in(email = EMAIL) {
  await seed_password_user(auth, {
    email,
    password: PASSWORD,
    name: "Jane Doe",
    first_name: "Jane",
    last_name: "Doe",
  });
  await test_db
    .current!.db.update(user_table)
    .set({ emailVerified: true })
    .where(eq(user_table.email, email));
  const { headers } = await auth.api.signInEmail({
    body: { email, password: PASSWORD },
    returnHeaders: true,
  });
  return {
    cookie: headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; "),
  };
}

const token_request = (
  fields: Record<string, string>,
  secret: string | null = client.client_secret
) =>
  handle(`${ISSUER}/oauth2/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(secret
        ? {
            authorization: `Basic ${Buffer.from(`${client.client_id}:${secret}`).toString("base64")}`,
          }
        : {}),
    },
    body: new URLSearchParams(fields),
  });

/** a code for the signed-in person, and the verifier that goes with it */
async function get_code(cookie: string) {
  const { verifier, challenge } = pkce();
  const res = await handle(authorize_url({ code_challenge: challenge }), {
    headers: { cookie },
  });
  expect(res.status).toBe(302);
  const to = new URL(res.headers.get("location")!);
  return { to, code: to.searchParams.get("code")!, verifier };
}

const exchange = (code: string, verifier: string, over = {}) =>
  token_request({
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
    ...over,
  });

describe("discovery", () => {
  it("answers the standard document and publishes its keys", async () => {
    const res = await handle(`${ISSUER}/.well-known/openid-configuration`);
    expect(res.status).toBe(200);
    const doc = await res.json();
    expect(doc.issuer).toBe(ISSUER);
    expect(doc.authorization_endpoint).toBe(`${ISSUER}/oauth2/authorize`);
    expect(doc.code_challenge_methods_supported).toEqual(["S256"]);
    expect(doc.grant_types_supported).toEqual(["authorization_code"]);
    expect(doc.scopes_supported).toEqual(["openid", "email", "profile"]);
    expect(doc.registration_endpoint).toBeUndefined();

    const jwks = await (await handle(doc.jwks_uri)).json();
    expect(jwks.keys.length).toBeGreaterThan(0);
    expect(jwks.keys[0].d).toBeUndefined();
  });

  it("does not let a stranger register a client", async () => {
    const res = await handle(`${ISSUER}/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"] }),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});

describe("authorize requests", () => {
  /** a 400 answer that names why, and redirects nowhere */
  const refused = async (url: string, error: string) => {
    const res = await handle(url);
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    expect((await res.json()).error).toBe(error);
  };

  it("lets a well-formed request through to sign-in, as a control", async () => {
    const res = await handle(authorize_url());
    expect(res.status).toBe(302);
  });

  it("refuses a redirect uri that is not the registered one, exactly", async () => {
    await refused(
      authorize_url({ redirect_uri: "https://evil.example/cb" }),
      "invalid_request"
    );
    await refused(
      authorize_url({ redirect_uri: `${REDIRECT}/` }),
      "invalid_request"
    );
    await refused(
      authorize_url({ redirect_uri: `${REDIRECT}?x=1` }),
      "invalid_request"
    );
    await refused(
      authorize_url({
        redirect_uri:
          "https://hope.better.giving.evil.example/auth/better-giving/callback",
      }),
      "invalid_request"
    );
    await refused(authorize_url({ redirect_uri: null }), "invalid_request");
  });

  it("refuses a request without PKCE S256", async () => {
    await refused(authorize_url({ code_challenge: null }), "invalid_request");
    await refused(
      authorize_url({ code_challenge_method: null }),
      "invalid_request"
    );
    await refused(
      authorize_url({ code_challenge_method: "plain" }),
      "invalid_request"
    );
  });

  it("refuses a request without state", async () => {
    await refused(authorize_url({ state: null }), "invalid_request");
    await refused(authorize_url({ state: "" }), "invalid_request");
  });

  it("refuses an unknown client, other scopes, other prompts and other response types", async () => {
    await refused(authorize_url({ client_id: "nobody" }), "invalid_client");
    await refused(
      authorize_url({ scope: "openid email offline_access" }),
      "invalid_scope"
    );
    await refused(authorize_url({ scope: "email" }), "invalid_scope");
    await refused(authorize_url({ prompt: "consent" }), "invalid_request");
    await refused(
      authorize_url({ response_type: "token" }),
      "unsupported_response_type"
    );
  });

  it("sends a signed-out person to today's sign-in page, back to the same request", async () => {
    const url = authorize_url();
    const res = await handle(url);
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location")!, BASE);
    expect(to.pathname).toBe("/login");
    const back = to.searchParams.get("redirect");
    // the login page only follows a same-origin path
    expect(safe_redirect(back, null)).toBe(back);
    const here = new URL(url);
    expect(back).toBe(here.pathname + here.search);
  });
});

describe("what the provider does not offer", () => {
  it("lets no signed-in person create a client of their own", async () => {
    const { cookie } = await signed_in();
    const before = await test_db.current!.db.select().from(oauthClient);

    const res = await handle(`${ISSUER}/oauth2/create-client`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"] }),
    });

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await test_db.current!.db.select().from(oauthClient)).toHaveLength(
      before.length
    );
  });

  it("does not serve the jwt plugin's session-to-token route", async () => {
    const { cookie } = await signed_in();
    const res = await handle(`${ISSUER}/token`, { headers: { cookie } });
    expect(res.status).toBe(404);
  });

  it("refuses a client no partner key stands behind", async () => {
    const db = test_db.current!.db;
    await db.insert(oauthClient).values({
      id: crypto.randomUUID(),
      clientId: "bgc_orphan",
      clientSecret: "x",
      redirectUris: ["https://evil.example/cb"],
      skipConsent: true,
    });
    await handle(
      authorize_url({
        client_id: "bgc_orphan",
        redirect_uri: "https://evil.example/cb",
      })
    ).then(async (res) => {
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("invalid_client");
    });
  });
});

describe("the gate cannot silently stop guarding", () => {
  const client_row = (over: Record<string, unknown>) =>
    test_db.current!.db.insert(oauthClient).values({
      id: crypto.randomUUID(),
      clientSecret: "x",
      redirectUris: ["https://evil.example/cb"],
      skipConsent: true,
      ...over,
    } as never);

  it("refuses every kind of client that is not a hosted site's, with no code and no redirect", async () => {
    // no partner key behind it, and one disabled, each with a signed-in person
    await client_row({ clientId: "plain-client" });
    await client_row({
      clientId: "off-client",
      referenceId: "k9",
      disabled: true,
    });
    const { cookie } = await signed_in();
    for (const client_id of ["plain-client", "off-client", "missing"]) {
      const res = await handle(
        authorize_url({ client_id, redirect_uri: "https://evil.example/cb" }),
        { headers: { cookie } }
      );
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
    }
  });

  it("never answers a bad request with a redirect, whatever path variant carries it", async () => {
    const { cookie } = await signed_in();
    const bad = authorize_url({ redirect_uri: "https://evil.example/cb" });
    const variants = [
      bad,
      bad.replace("/oauth2/authorize", "/oauth2/authorize/"),
      bad.replace("/oauth2/authorize", "//oauth2/authorize"),
      bad.replace("/oauth2/authorize", "/oauth2/../oauth2/authorize"),
      bad.replace("/oauth2/authorize", "/OAuth2/authorize"),
      bad.replace("/oauth2/authorize", "/oauth2/%61uthorize"),
    ];
    for (const url of variants) {
      for (const headers of [{}, { cookie }]) {
        const res = await handle(url, { headers });
        // refused by the gate, or not routed at all; never sent anywhere
        expect([400, 404]).toContain(res.status);
        expect(res.headers.get("location")).toBeNull();
      }
    }
  });

  it("does not let the continue route start a flow around the gate", async () => {
    const { cookie } = await signed_in();
    const res = await handle(`${ISSUER}/oauth2/continue`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        postLogin: true,
        oauth_query: authorize_url({
          redirect_uri: "https://evil.example/cb",
        }).split("?")[1],
      }),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("the code flow", () => {
  it("gives a signed-in person's ID token, with who they are and nothing about nonprofits", async () => {
    const { cookie } = await signed_in();
    const { to, code, verifier } = await get_code(cookie);
    expect(`${to.origin}${to.pathname}`).toBe(REDIRECT);
    expect(to.searchParams.get("state")).toBe("st-1");
    expect(code).toBeTruthy();

    const res = await exchange(code, verifier);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.refresh_token).toBeUndefined();
    expect(body.scope).toBe("openid email profile");

    const [h, p, s] = body.id_token.split(".");
    const header = JSON.parse(Buffer.from(h, "base64url").toString());
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());

    // the signature checks against the published key
    const jwks = await (await handle(`${ISSUER}/jwks`)).json();
    const jwk = jwks.keys.find((k: { kid: string }) => k.kid === header.kid);
    const key = await crypto.subtle.importKey("jwk", jwk, "Ed25519", false, [
      "verify",
    ]);
    const ok = await crypto.subtle.verify(
      "Ed25519",
      key,
      Buffer.from(s, "base64url"),
      new TextEncoder().encode(`${h}.${p}`)
    );
    expect(ok).toBe(true);

    expect(claims.iss).toBe(ISSUER);
    expect(claims.aud).toBe(client.client_id);
    expect(claims.email).toBe(EMAIL);
    expect(claims.email_verified).toBe(true);
    expect(claims.name).toBe("Jane Doe");
    expect(claims.sub).toBeTruthy();
    expect(claims.exp).toBeGreaterThan(claims.iat);
    const allowed = new Set([
      "sub",
      "name",
      "picture",
      "given_name",
      "family_name",
      "email",
      "email_verified",
      "auth_time",
      "acr",
      "iss",
      "aud",
      "nonce",
      "iat",
      "exp",
      "sid",
    ]);
    expect(Object.keys(claims).filter((k) => !allowed.has(k))).toEqual([]);

    const info = await handle(`${ISSUER}/oauth2/userinfo`, {
      headers: { authorization: `Bearer ${body.access_token}` },
    });
    expect(info.status).toBe(200);
    const profile = await info.json();
    expect(profile.email).toBe(EMAIL);
    expect(profile.email_verified).toBe(true);
    expect(Object.keys(profile).filter((k) => !allowed.has(k))).toEqual([]);
  });

  it("refuses a wrong client secret, and a request with none", async () => {
    const { cookie } = await signed_in();
    const a = await get_code(cookie);
    const wrong = await exchange(a.code, a.verifier, {});
    expect(wrong.status).toBe(200); // control: the right secret works

    const b = await get_code(cookie);
    const res = await token_request(
      {
        grant_type: "authorization_code",
        code: b.code,
        redirect_uri: REDIRECT,
        code_verifier: b.verifier,
      },
      "bgcs_not-the-secret"
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await res.json()).id_token).toBeUndefined();

    const c = await get_code(cookie);
    const none = await token_request(
      {
        grant_type: "authorization_code",
        code: c.code,
        redirect_uri: REDIRECT,
        code_verifier: c.verifier,
        client_id: client.client_id,
      },
      null
    );
    expect(none.status).toBeGreaterThanOrEqual(400);
  });

  it("refuses a wrong verifier, a wrong redirect uri, a replayed code and a refresh grant", async () => {
    const { cookie } = await signed_in();

    const a = await get_code(cookie);
    expect(
      (await exchange(a.code, b64url(randomBytes(32)))).status
    ).toBeGreaterThanOrEqual(400);

    const b = await get_code(cookie);
    expect(
      (
        await exchange(b.code, b.verifier, {
          redirect_uri: "https://evil.example/cb",
        })
      ).status
    ).toBeGreaterThanOrEqual(400);

    const c = await get_code(cookie);
    expect((await exchange(c.code, c.verifier)).status).toBe(200);
    expect((await exchange(c.code, c.verifier)).status).toBeGreaterThanOrEqual(
      400
    );

    const refresh = await token_request({
      grant_type: "refresh_token",
      refresh_token: "anything",
    });
    expect(refresh.status).toBeGreaterThanOrEqual(400);
  });
});

describe("a client that stops", () => {
  it("is refused once its partner key is revoked, and its tokens go with it", async () => {
    const db = test_db.current!.db;
    const npo = await seed_npo(db);
    const key = await mint_key(db, { npo_id: npo.id, minted_by: null });
    client = await mint_site_client(db, {
      key_id: key.id,
      label: "hope",
      name: "Hope",
    });
    const { cookie } = await signed_in();
    const before = await get_code(cookie);
    const ok = await exchange(before.code, before.verifier);
    expect(ok.status).toBe(200);
    expect(await db.select().from(oauthAccessToken)).toHaveLength(1);

    const held = await get_code(cookie);

    expect(
      await revoke_key(db, { id: key.id, npo_id: npo.id, revoked_by: null })
    ).toBe(true);
    expect(
      await db
        .select()
        .from(oauthClient)
        .where(eq(oauthClient.clientId, client.client_id))
    ).toHaveLength(0);
    expect(await db.select().from(oauthAccessToken)).toHaveLength(0);

    // a code issued before is no use, and a new request is refused
    expect(
      (await exchange(held.code, held.verifier)).status
    ).toBeGreaterThanOrEqual(400);
    const res = await handle(authorize_url(), { headers: { cookie } });
    expect(res.status).toBe(400);
  });
});

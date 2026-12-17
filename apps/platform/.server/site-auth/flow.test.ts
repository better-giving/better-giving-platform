import { generateKeyPairSync } from "node:crypto";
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
import { stored_client } from "../hosting/platform-client";
import { put_members } from "../partner/members";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites, site_sessions } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import { partner_members } from "../pg/schema/partner";
import { create_test_db, type TestDb } from "../pg/test-utils/pglite";
import { begin_sign_in, finish_sign_in, origin_of } from "./flow";

let t: TestDb;
const as_db = (x: unknown) => x as DbOrTx;

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const public_jwk = {
  ...publicKey.export({ format: "jwk" }),
  kid: "k1",
  alg: "RS256",
  use: "sig",
};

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
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seed_hosted(label: string, npo_tag: string) {
  const npo = (await seed_npo(t.db, {
    slug: label,
    name: label,
    registration_number: npo_tag,
  }))!;
  const client = {
    client_id: "bgp_test_client",
    client_secret: "bgcs_test_secret",
  };
  await t.db.insert(hosted_sites).values({
    npo_id: npo.id,
    label,
    state: "live",
    ready_at: new Date().toISOString(),
    ...stored_client(client),
  });
  await put_members(as_db(t.db), npo.id, 1, [
    { email: "ada@hope.test", money: true },
  ]);
  return { npo, client };
}

function mock_oidc_site(origin: string, client_id: string) {
  let last_nonce = "";
  const seen: string[] = [];
  const handle = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    seen.push(url);
    if (url === `${origin}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: origin,
        authorization_endpoint: `${origin}/oidc/authorize`,
        token_endpoint: `${origin}/oidc/token`,
        jwks_uri: `${origin}/oidc/jwks`,
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
      });
    }
    if (url === `${origin}/oidc/token`) {
      const id_token = await new jose.SignJWT({
        email: "ada@hope.test",
        email_verified: true,
        nonce: last_nonce,
      })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(origin)
        .setAudience(client_id)
        .setSubject("sub-1")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      return Response.json({ id_token });
    }
    if (url === `${origin}/oidc/jwks`) {
      return Response.json({ keys: [public_jwk] });
    }
    return new Response(null, { status: 404 });
  });
  return {
    seen,
    handle,
    set_nonce(nonce: string) {
      last_nonce = nonce;
    },
  };
}

describe("origin_of", () => {
  test("a declared override puts the site at that origin", () => {
    vi.stubEnv(
      "HOSTED_SITE_ORIGIN_OVERRIDES",
      "demo=https://bg-standalone-demo.fly.dev, other=https://other.example"
    );
    expect(origin_of("demo")).toBe("https://bg-standalone-demo.fly.dev");
    expect(origin_of("other")).toBe("https://other.example");
  });

  test("with no declared match the site sits at its own host", () => {
    vi.stubEnv(
      "HOSTED_SITE_ORIGIN_OVERRIDES",
      "demo=https://bg-standalone-demo.fly.dev"
    );
    expect(origin_of("another")).toBe("https://another.better.giving");
    vi.stubEnv("HOSTED_SITE_ORIGIN_OVERRIDES", "");
    expect(origin_of("demo")).toBe("https://demo.better.giving");
  });

  test("STAGE=production still honors a matching override", () => {
    vi.stubEnv("STAGE", "production");
    vi.stubEnv(
      "HOSTED_SITE_ORIGIN_OVERRIDES",
      "demo=https://bg-standalone-demo.fly.dev"
    );
    expect(origin_of("demo")).toBe("https://bg-standalone-demo.fly.dev");
  });

  test("skips pairs without a label or an HTTPS origin", () => {
    vi.stubEnv(
      "HOSTED_SITE_ORIGIN_OVERRIDES",
      "demo=http://insecure.example,=https://no-label.example,other=https://ok.example"
    );
    expect(origin_of("demo")).toBe("https://demo.better.giving");
    expect(origin_of("other")).toBe("https://ok.example");
  });
});

describe("OIDC backchannel routing via TENANT_INGRESS", () => {
  test.each(["staging", "production"])(
    "routes discovery, token exchange and JWKS through tenant_ingress while redirecting browser to public host when STAGE=%s",
    async (stage) => {
      vi.stubEnv("STAGE", stage);
      const { npo, client } = await seed_hosted("hope-water", "EIN-OIDC-1");
      const origin = "https://hope-water.better.giving";
      const oidc = mock_oidc_site(origin, client.client_id);
      const public_fetch = vi.fn();
      vi.stubGlobal("fetch", public_fetch);

      const begun = await begin_sign_in(
        {
          db: as_db(t.db),
          base_url: "https://better.giving",
          tenant_ingress: { fetch: oidc.handle },
        },
        {
          label: "hope-water",
          next: null,
          url: new URL("https://better.giving/auth/site/hope-water"),
        }
      );

      expect(begun.kind).toBe("redirect");
      if (begun.kind !== "redirect") return;
      const redirect_url = new URL(begun.to);
      expect(redirect_url.origin).toBe(origin);
      expect(redirect_url.pathname).toBe("/oidc/authorize");
      const state = redirect_url.searchParams.get("state")!;
      const nonce = redirect_url.searchParams.get("nonce")!;
      oidc.set_nonce(nonce);

      const cookie_pair = begun.cookie.split(";")[0];
      const finished = await finish_sign_in(
        {
          db: as_db(t.db),
          base_url: "https://better.giving",
          tenant_ingress: { fetch: oidc.handle },
        },
        new Request(
          `https://better.giving/auth/site/callback?code=c1&state=${encodeURIComponent(state)}`,
          { headers: { cookie: cookie_pair } }
        )
      );

      expect(finished.kind).toBe("signed_in");
      if (finished.kind === "signed_in") {
        expect(finished.to).toContain(`/admin/${npo.id}/`);
      }
      expect(public_fetch).not.toHaveBeenCalled();
      expect(oidc.seen).toEqual([
        `${origin}/.well-known/openid-configuration`,
        `${origin}/.well-known/openid-configuration`,
        `${origin}/oidc/token`,
        `${origin}/oidc/jwks`,
      ]);
    }
  );

  test("bypasses tenant_ingress when HOSTED_SITE_ORIGIN_OVERRIDES points the label at an external host, regardless of STAGE", async () => {
    vi.stubEnv("STAGE", "production");
    vi.stubEnv(
      "HOSTED_SITE_ORIGIN_OVERRIDES",
      "demo=https://bg-standalone-demo.fly.dev"
    );
    const { npo, client } = await seed_hosted("demo", "EIN-OIDC-2");
    const override_origin = "https://bg-standalone-demo.fly.dev";
    const oidc = mock_oidc_site(override_origin, client.client_id);
    const ingress = { fetch: vi.fn() };
    vi.stubGlobal("fetch", oidc.handle);

    const begun = await begin_sign_in(
      {
        db: as_db(t.db),
        base_url: "https://better-giving.dev",
        tenant_ingress: ingress,
      },
      {
        label: "demo",
        next: null,
        url: new URL("https://better-giving.dev/auth/site/demo"),
      }
    );

    expect(begun.kind).toBe("redirect");
    if (begun.kind !== "redirect") return;
    const redirect_url = new URL(begun.to);
    expect(redirect_url.origin).toBe(override_origin);
    oidc.set_nonce(redirect_url.searchParams.get("nonce")!);

    const finished = await finish_sign_in(
      {
        db: as_db(t.db),
        base_url: "https://better-giving.dev",
        tenant_ingress: ingress,
      },
      new Request(
        `https://better-giving.dev/auth/site/callback?code=c1&state=${encodeURIComponent(
          redirect_url.searchParams.get("state")!
        )}`,
        { headers: { cookie: begun.cookie.split(";")[0] } }
      )
    );

    expect(finished.kind).toBe("signed_in");
    if (finished.kind === "signed_in") {
      expect(finished.to).toContain(`/admin/${npo.id}/`);
    }
    expect(ingress.fetch).not.toHaveBeenCalled();
    expect(oidc.seen).toEqual([
      `${override_origin}/.well-known/openid-configuration`,
      `${override_origin}/.well-known/openid-configuration`,
      `${override_origin}/oidc/token`,
      `${override_origin}/oidc/jwks`,
    ]);
  });

  test("keeps routing over tenant_ingress when HOSTED_SITE_ORIGIN_OVERRIDES has no match for the label", async () => {
    vi.stubEnv(
      "HOSTED_SITE_ORIGIN_OVERRIDES",
      "other=https://other.example,demo=http://insecure.example"
    );
    const { npo, client } = await seed_hosted("demo", "EIN-OIDC-3");
    const registry_origin = "https://demo.better.giving";
    const oidc = mock_oidc_site(registry_origin, client.client_id);
    const public_fetch = vi.fn();
    vi.stubGlobal("fetch", public_fetch);

    const begun = await begin_sign_in(
      {
        db: as_db(t.db),
        base_url: "https://better.giving",
        tenant_ingress: { fetch: oidc.handle },
      },
      {
        label: "demo",
        next: null,
        url: new URL("https://better.giving/auth/site/demo"),
      }
    );

    expect(begun.kind).toBe("redirect");
    if (begun.kind !== "redirect") return;
    const redirect_url = new URL(begun.to);
    expect(redirect_url.origin).toBe(registry_origin);
    oidc.set_nonce(redirect_url.searchParams.get("nonce")!);

    const finished = await finish_sign_in(
      {
        db: as_db(t.db),
        base_url: "https://better.giving",
        tenant_ingress: { fetch: oidc.handle },
      },
      new Request(
        `https://better.giving/auth/site/callback?code=c1&state=${encodeURIComponent(
          redirect_url.searchParams.get("state")!
        )}`,
        { headers: { cookie: begun.cookie.split(";")[0] } }
      )
    );

    expect(finished.kind).toBe("signed_in");
    if (finished.kind === "signed_in") {
      expect(finished.to).toContain(`/admin/${npo.id}/`);
    }
    expect(public_fetch).not.toHaveBeenCalled();
    expect(oidc.seen).toEqual([
      `${registry_origin}/.well-known/openid-configuration`,
      `${registry_origin}/.well-known/openid-configuration`,
      `${registry_origin}/oidc/token`,
      `${registry_origin}/oidc/jwks`,
    ]);
  });
});

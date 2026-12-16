import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import * as jose from "jose";
import { next_of } from "@/site-pages";
import type { IFetcherBinding } from "../cloudflare";
import { tenant_ingress_binding } from "../hosting/ingress";
import { site_host } from "../hosting/label";
import { client_of } from "../hosting/platform-client";
import { seal, unseal } from "../partner/keys";
import { member_list } from "../partner/members";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { create_site_session, session_cookie } from "./session";

/** Platform is an OpenID Connect client of each hosted site: authorization
 * code flow with PKCE S256, `state` and a nonce, one exact redirect URI, and
 * the three scopes. the site is the provider, so what Platform trusts is its
 * signed ID token: issuer, audience (Platform's client id), signature from the
 * site's own JWKS, expiry and nonce, and `email_verified: true`. */

const FLOW_COOKIE = "bg_site_flow";
const FLOW_TTL_S = 600;
const SCOPES = "openid email profile";
const ALGS = ["RS256", "ES256", "EdDSA"];
const TIMEOUT_MS = 10_000;

export const redirect_uri_of = (base_url: string) =>
  `${base_url}/auth/site/callback`;

export interface IFlowDeps {
  db: DbOrTx;
  base_url: string;
  /** the transport, so a test can stand in for the site */
  fetch?: typeof fetch;
  /** `TenantIngress` Service Binding override (defaults to
   * `worker_bindings()?.TENANT_INGRESS`) */
  tenant_ingress?: IFetcherBinding;
  now?: Date;
}

interface IDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  post_auth: boolean;
}

class Refused extends Error {}

/** why a sign-in did not finish, for whoever runs the site: the reason and the
 * address, never a token, code or secret */
const why = (label: string, err: unknown) =>
  console.warn(
    // only our own reasons carry their text: a parser or transport error can
    // quote what the site sent
    `site sign-in refused for ${label}: ${err instanceof Refused ? err.message : err instanceof Error ? err.name : "unknown"}`
  );

const b64url = (b: Buffer) => b.toString("base64url");
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

async function site_by_label(db: DbOrTx, label: string) {
  const [site] = await db
    .select()
    .from(hosted_sites)
    .where(eq(hosted_sites.label, label));
  return site && site.state === "live" ? site : null;
}

/** whether a live hosted site has this address; the sign-in page's first step */
export async function site_exists(
  db: DbOrTx,
  label: string
): Promise<string | null> {
  const clean = label.trim().toLowerCase();
  const site = await site_by_label(db, clean);
  return site && client_of(site) ? clean : null;
}

/** where a site lives. only for a test site that has no hosting layer, so it
 * sits at its own origin: `HOSTED_SITE_ORIGIN_OVERRIDES` is `label=https://host`
 * pairs, comma separated. production never reads it, whatever it holds, and a
 * pair that is not a label and an https origin is skipped */
export function origin_of(label: string): string {
  const raw = process.env.HOSTED_SITE_ORIGIN_OVERRIDES;
  if (raw && process.env.STAGE !== "production") {
    for (const pair of raw.split(",")) {
      const at = pair.indexOf("=");
      if (at < 1 || pair.slice(0, at).trim() !== label) continue;
      try {
        const url = new URL(pair.slice(at + 1).trim());
        if (url.protocol === "https:") return url.origin;
      } catch {
        // not a url: the label keeps its own address
      }
    }
  }
  return `https://${site_host(label)}`;
}

/** the server-to-server transport for OIDC discovery, token exchange and JWKS:
 * routes over `TENANT_INGRESS` when the site uses its registry host (no
 * `HOSTED_SITE_ORIGIN_OVERRIDES` override) and the binding is present */
function backchannel_fetch(label: string, deps: IFlowDeps): typeof fetch {
  if (deps.fetch) return deps.fetch;
  if (origin_of(label) === `https://${site_host(label)}`) {
    const binding = deps.tenant_ingress ?? tenant_ingress_binding();
    if (binding) return (input, init) => binding.fetch(input, init);
  }
  return fetch;
}

async function discover(label: string, f: typeof fetch): Promise<IDiscovery> {
  const origin = origin_of(label);
  const res = await f(`${origin}/.well-known/openid-configuration`, {
    headers: { accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Refused(`discovery answered ${res.status}`);
  const doc = (await res.json()) as Record<string, unknown>;
  // the issuer is the site itself, and every endpoint stays on its host: a
  // document that points elsewhere is not this site's
  if (doc.issuer !== origin) throw new Refused("issuer");
  const on_site = (v: unknown) => {
    if (typeof v !== "string") throw new Refused("endpoint");
    if (!v.startsWith(`${origin}/`)) throw new Refused("endpoint");
    return v;
  };
  const methods = doc.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes("S256")) {
    throw new Refused("pkce");
  }
  const auth_methods = doc.token_endpoint_auth_methods_supported;
  return {
    issuer: origin,
    authorization_endpoint: on_site(doc.authorization_endpoint),
    token_endpoint: on_site(doc.token_endpoint),
    jwks_uri: on_site(doc.jwks_uri),
    post_auth:
      Array.isArray(auth_methods) &&
      !auth_methods.includes("client_secret_basic") &&
      auth_methods.includes("client_secret_post"),
  };
}

interface IFlowState {
  label: string;
  npo_id: number;
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  exp: number;
}

const flow_cookie = (value: string, url: URL, max_age: number) =>
  `${FLOW_COOKIE}=${value}; Path=/auth/site; HttpOnly; SameSite=Lax; Max-Age=${max_age}${url.protocol === "https:" ? "; Secure" : ""}`;

const flow_of = (request: Request): IFlowState | null => {
  const header = request.headers.get("cookie");
  const raw = header
    ?.split(";")
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${FLOW_COOKIE}=`))
    ?.slice(FLOW_COOKIE.length + 1);
  if (!raw) return null;
  try {
    return JSON.parse(unseal(raw)) as IFlowState;
  } catch {
    return null;
  }
};

export type Begin =
  | { kind: "redirect"; to: string; cookie: string }
  | { kind: "no_site" }
  | { kind: "failed" };

/** the first leg: where to send the person (the site's sign-in) and the cookie
 * that remembers this attempt. `next` is held to the nonprofit's allowed pages */
export async function begin_sign_in(
  deps: IFlowDeps,
  args: { label: string; next: string | null; url: URL }
): Promise<Begin> {
  const label = args.label.trim().toLowerCase();
  const site = await site_by_label(deps.db, label);
  const client = site ? client_of(site) : null;
  if (!site || !client) return { kind: "no_site" };
  const now = deps.now ?? new Date();
  try {
    const disc = await discover(label, backchannel_fetch(label, deps));
    const state = b64url(randomBytes(24));
    const nonce = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(32));
    const challenge = b64url(createHash("sha256").update(verifier).digest());
    const to = new URL(disc.authorization_endpoint);
    to.searchParams.set("response_type", "code");
    to.searchParams.set("client_id", client.client_id);
    to.searchParams.set("redirect_uri", redirect_uri_of(deps.base_url));
    to.searchParams.set("scope", SCOPES);
    to.searchParams.set("state", state);
    to.searchParams.set("nonce", nonce);
    to.searchParams.set("code_challenge", challenge);
    to.searchParams.set("code_challenge_method", "S256");
    const flow: IFlowState = {
      label,
      npo_id: site.npo_id,
      state,
      nonce,
      verifier,
      next: next_of(site.npo_id, args.next),
      exp: now.getTime() + FLOW_TTL_S * 1000,
    };
    return {
      kind: "redirect",
      to: to.toString(),
      cookie: flow_cookie(seal(JSON.stringify(flow)), args.url, FLOW_TTL_S),
    };
  } catch (err) {
    // an unreachable site, or one whose discovery is not its own
    why(label, err);
    return { kind: "failed" };
  }
}

export type Finish =
  | { kind: "signed_in"; to: string; cookies: string[] }
  /** back from the site with an address the site's list does not admit */
  | {
      kind: "denied";
      reason: "not_on_team" | "no_money";
      label: string;
      cookies: string[];
    }
  | { kind: "failed"; cookies: string[] };

/** the second leg: trades the code for the site's ID token and decides whether
 * this person is admitted. only a verified email on the nonprofit's list with
 * money access gets a session; no Better Giving account is made or needed */
export async function finish_sign_in(
  deps: IFlowDeps,
  request: Request
): Promise<Finish> {
  const url = new URL(request.url);
  const clear = [flow_cookie("", url, 0)];
  const failed: Finish = { kind: "failed", cookies: clear };
  const flow = flow_of(request);
  const now = deps.now ?? new Date();
  if (!flow || flow.exp < now.getTime()) return failed;

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (url.searchParams.get("error") || !code || !state) return failed;
  if (!same(state, flow.state)) return failed;

  const site = await site_by_label(deps.db, flow.label);
  const client = site ? client_of(site) : null;
  if (!site || !client || site.npo_id !== flow.npo_id) return failed;

  const f = backchannel_fetch(flow.label, deps);
  let email: string;
  try {
    const disc = await discover(flow.label, f);
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirect_uri_of(deps.base_url),
      code_verifier: flow.verifier,
    });
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    };
    if (disc.post_auth) {
      body.set("client_id", client.client_id);
      body.set("client_secret", client.client_secret);
    } else {
      headers.authorization = `Basic ${Buffer.from(
        `${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret)}`
      ).toString("base64")}`;
    }
    const res = await f(disc.token_endpoint, {
      method: "POST",
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Refused(`token endpoint answered ${res.status}`);
    const tokens = (await res.json()) as { id_token?: unknown };
    if (typeof tokens.id_token !== "string") throw new Refused("no id_token");

    const jwks_res = await f(disc.jwks_uri, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!jwks_res.ok) throw new Refused(`jwks answered ${jwks_res.status}`);
    const jwks = jose.createLocalJWKSet(
      (await jwks_res.json()) as jose.JSONWebKeySet
    );
    const { payload } = await jose.jwtVerify(tokens.id_token, jwks, {
      issuer: disc.issuer,
      audience: client.client_id,
      algorithms: ALGS,
      requiredClaims: ["exp", "iat", "sub"],
      clockTolerance: 30,
      currentDate: now,
    });
    if (typeof payload.nonce !== "string" || !same(payload.nonce, flow.nonce)) {
      throw new Refused("nonce");
    }
    if (payload.email_verified !== true)
      throw new Refused("email not verified");
    if (typeof payload.email !== "string" || !payload.email) {
      throw new Refused("no email");
    }
    email = payload.email.trim().toLowerCase();
  } catch (err) {
    why(flow.label, err);
    return failed;
  }

  const list = await member_list(deps.db, flow.npo_id);
  const person = list?.find((m) => m.email === email);
  if (!person) {
    return {
      kind: "denied",
      reason: "not_on_team",
      label: flow.label,
      cookies: clear,
    };
  }
  if (!person.money) {
    return {
      kind: "denied",
      reason: "no_money",
      label: flow.label,
      cookies: clear,
    };
  }

  const session = await create_site_session(deps.db, {
    npo_id: flow.npo_id,
    email,
    now,
  });
  return {
    kind: "signed_in",
    to: next_of(flow.npo_id, flow.next),
    cookies: [session_cookie(session.token, session.expires_at, url), ...clear],
  };
}

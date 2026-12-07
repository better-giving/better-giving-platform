import { oauthProvider } from "@better-auth/oauth-provider";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { jwt } from "better-auth/plugins/jwt";
import { login_url } from "#/helpers/login-url";
import { hash_client_secret, SITE_SCOPES } from "$/hosting/oauth-client";

/** Platform is an OpenID Connect provider for hosted sites and nothing else:
 * authorization code only, PKCE S256, one client per tenant that Platform
 * itself creates (`$/hosting/oauth-client`), and no consent screen. the ID
 * token and userinfo carry the person and nothing about nonprofits. */

/** the issuer is the auth base url, so discovery sits at the standard
 * `<issuer>/.well-known/openid-configuration` and `iss` in every ID token is
 * that url. ID tokens are signed with the jwt plugin's key pair (published at
 * `/jwks`), because a client secret is stored only as a hash and cannot sign */
export const hosted_jwt = (issuer: string) =>
  jwt({
    jwt: { issuer },
    // the plugin's session-to-jwt header and `/token` are not part of this
    disableSettingJwtHeader: true,
  });

export const hosted_oauth_provider = () =>
  oauthProvider({
    // never reached: `hosted_authorize_gate` sends a signed-out person to
    // `/login` itself, and every client skips consent
    loginPage: "/login",
    consentPage: "/login",
    scopes: SITE_SCOPES,
    grantTypes: ["authorization_code"],
    storeClientSecret: { hash: hash_client_secret },
    // a client is created at provisioning, never by itself: not by
    // registration, and not by a signed-in person through the plugin's own
    // client endpoints, which `clientPrivileges` closes for everyone
    allowDynamicClientRegistration: false,
    allowUnauthenticatedClientRegistration: false,
    clientPrivileges: () => false,
    accessTokenExpiresIn: 60 * 10,
    idTokenExpiresIn: 60 * 10,
    codeExpiresIn: 60,
    // discovery is the OIDC document; no oauth-authorization-server one is served
    silenceWarnings: { oauthAuthServerConfig: true },
  });

const refuse = (error: string, error_description: string): never => {
  throw new APIError("BAD_REQUEST", { error, error_description });
};

interface IAuthorizeQuery {
  client_id?: string;
  redirect_uri?: string;
  response_type?: string;
  state?: string;
  scope?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  prompt?: string;
}

/** runs ahead of `/oauth2/authorize` and settles, before anyone is sent
 * anywhere, what the plugin leaves loose: the redirect URI is one the client
 * holds, character for character, and is never redirected to otherwise; `state`
 * and PKCE S256 are required; only the three scopes are asked for; and no
 * prompt but `none` is allowed, as no other screen exists. a person who is not signed in
 * goes to today's sign-in page and comes back to this same request. */
export const hosted_authorize_gate = () =>
  ({
    id: "hosted-authorize-gate",
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === "/oauth2/authorize",
          handler: createAuthMiddleware(async (ctx) => {
            const q = (ctx.query ?? {}) as IAuthorizeQuery;
            if (!q.client_id) refuse("invalid_client", "client_id is required");
            const client = await ctx.context.adapter.findOne<{
              disabled: boolean | null;
              redirectUris: string[];
              referenceId: string | null;
            }>({
              model: "oauthClient",
              where: [{ field: "clientId", value: q.client_id! }],
            });
            // only a site's client, which carries its partner key's id
            if (!client || client.disabled || !client.referenceId) {
              return refuse("invalid_client", "unknown client");
            }
            if (
              !q.redirect_uri ||
              !client.redirectUris.includes(q.redirect_uri)
            ) {
              return refuse("invalid_request", "invalid redirect uri");
            }
            if (q.response_type !== "code") {
              return refuse(
                "unsupported_response_type",
                "response_type must be code"
              );
            }
            if (!q.state) return refuse("invalid_request", "state is required");
            if (!q.code_challenge || q.code_challenge_method !== "S256") {
              return refuse("invalid_request", "pkce with S256 is required");
            }
            const scopes = (q.scope ?? "").split(" ").filter(Boolean);
            if (!scopes.includes("openid")) {
              return refuse("invalid_scope", "scope must include openid");
            }
            if (scopes.some((s) => !SITE_SCOPES.includes(s))) {
              return refuse("invalid_scope", "scope is not supported");
            }
            const prompts = (q.prompt ?? "").split(" ").filter(Boolean);
            if (prompts.some((p) => p !== "none")) {
              return refuse("invalid_request", "prompt is not supported");
            }

            if (prompts.includes("none") || (await getSessionFromCtx(ctx))) {
              return;
            }
            // the request's own path and query, back to this endpoint once
            // signed in. `/login` follows only a same-origin path
            const here = new URL(ctx.request!.url);
            throw ctx.redirect(login_url(here.pathname + here.search));
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;

import { createHash, randomBytes } from "node:crypto";
import type { DbOrTx } from "../pg/queries/helpers";
import { oauthClient } from "../pg/schema/oauth";
import { site_host } from "./label";

/** what a hosted site may ask for: who the person is, nothing about nonprofits */
export const SITE_SCOPES = ["openid", "email", "profile"];

/** where the site takes the code back; the only redirect URI its client holds */
export const callback_url = (label: string) =>
  `https://${site_host(label)}/auth/better-giving/callback`;

/** how a client secret is kept. the secret is 32 random bytes, so a plain
 * digest is enough, as it is for partner keys. the provider plugin hashes the
 * secret a token request presents with this same function */
export const hash_client_secret = (secret: string) =>
  createHash("sha256").update(secret, "utf8").digest("base64url");

export interface ISiteClient {
  client_id: string;
  /** the only time the secret exists outside its hash */
  client_secret: string;
}

/** a client for the site, tied to the partner key minted with it: when that
 * key is revoked the client goes with it (`revoke_key`). only the hash of the
 * secret is stored */
export async function mint_site_client(
  db: DbOrTx,
  args: { key_id: string; label: string; name: string }
): Promise<ISiteClient> {
  const client_id = `site_${randomBytes(16).toString("base64url")}`;
  const client_secret = `bgcs_${randomBytes(32).toString("base64url")}`;
  const now = new Date();
  await db.insert(oauthClient).values({
    id: crypto.randomUUID(),
    clientId: client_id,
    clientSecret: hash_client_secret(client_secret),
    name: args.name,
    redirectUris: [callback_url(args.label)],
    scopes: SITE_SCOPES,
    grantTypes: ["authorization_code"],
    responseTypes: ["code"],
    tokenEndpointAuthMethod: "client_secret_basic",
    type: "web",
    public: false,
    // PKCE is required of every client; no consent screen exists for these
    requirePKCE: true,
    skipConsent: true,
    disabled: false,
    referenceId: args.key_id,
    createdAt: now,
    updatedAt: now,
  });
  return { client_id, client_secret };
}

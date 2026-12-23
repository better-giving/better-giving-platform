import { randomBytes } from "node:crypto";
import { seal, unseal } from "../partner/keys";

export interface IPlatformClient {
  client_id: string;
  client_secret: string;
}

/** Platform's own client at a site's sign-in, minted with the partner key and
 * sent to the site once, in the tenant PUT. the `bgcs_` prefix is in
 * `scrub`, so an error that echoes the request is cleaned of it */
export const mint_platform_client = (): IPlatformClient => ({
  client_id: `bgp_${randomBytes(16).toString("base64url")}`,
  client_secret: `bgcs_${randomBytes(32).toString("base64url")}`,
});

/** what the site row keeps: the id, and the secret sealed, because Platform
 * presents it when it trades a code for the site's ID token */
export const stored_client = (c: IPlatformClient) => ({
  platform_client_id: c.client_id,
  platform_client_secret_sealed: seal(c.client_secret),
});

export const client_of = (site: {
  platform_client_id: string | null;
  platform_client_secret_sealed: string | null;
}): IPlatformClient | null => {
  if (!site.platform_client_id || !site.platform_client_secret_sealed) {
    return null;
  }
  try {
    return {
      client_id: site.platform_client_id,
      client_secret: unseal(site.platform_client_secret_sealed),
    };
  } catch {
    // a secret that cannot be opened (sealed under a key that has since
    // changed, or damaged) is no client: the site is repaired, not signed in to
    console.warn(
      `platform client ${site.platform_client_id}: secret cannot be opened`
    );
    return null;
  }
};

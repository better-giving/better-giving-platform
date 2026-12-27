import { get_site, type SiteRow } from "$/hosting/registry";
import { problem } from "$/partner/problem";
import type { Db } from "$/pg/db";
import {
  type Bucket,
  type IPartnerContext,
  type LiveKey,
  open_key,
} from "./gate";

export interface IOpenSite {
  key: LiveKey;
  site: SiteRow;
}

/** a call only the nonprofit's own hosted site may make: over its Service
 * Binding, or with the bearer key its site row names, charged against `bucket`.
 * another key of the nonprofit, or a nonprofit whose site is missing or
 * failed, is refused as an unknown key is */
export async function open_site(
  db: Db,
  request: Request,
  bucket: Bucket,
  context: IPartnerContext
): Promise<IOpenSite | Response> {
  const key = await open_key(db, request, bucket, context);
  if (key instanceof Response) return key;

  const site = await get_site(db, key.npo_id);
  const is_binding = key.id === `binding:${key.npo_id}`;
  if (
    !site ||
    site.state === "failed" ||
    (!is_binding && site.partner_key_id !== key.id)
  ) {
    return problem("key_invalid");
  }
  return { key, site };
}

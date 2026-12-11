import { sql } from "drizzle-orm";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { partner_keys } from "../pg/schema/partner";

/** the site's partner key exists and is not revoked. a site whose key was
 * revoked or rotated away, or that holds none, cannot create payments or
 * receive events, so it is not ready whatever `ready_at` says. kept apart from
 * `registry.ts`, which reaches key minting and its node-only crypto, so the
 * public lookups in `public.ts` stay importable from client-bundled code */
export const partner_key_live = sql`exists (select 1 from ${partner_keys} where ${partner_keys.id} = ${hosted_sites.partner_key_id} and ${partner_keys.npo_id} = ${hosted_sites.npo_id} and ${partner_keys.revoked_at} is null)`;

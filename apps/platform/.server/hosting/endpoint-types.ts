import { eq, sql } from "drizzle-orm";
import { EVENT_TYPES } from "../partner/event-types";
import { update_endpoint } from "../partner/webhook-endpoints";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { partner_webhook_endpoints as endpoints } from "../pg/schema/partner";
import { events_url } from "./provision";

/**
 * a hosted site never sets up its own endpoint: provisioning makes it, with
 * every event type there was then. this adds the types added since to each
 * hosted site's own endpoint (the one at its `events_url`), so a new event
 * type reaches every hosted site with no step on the site. only adds: a type
 * the endpoint takes stays. returns how many endpoints it changed
 */
export async function hosted_endpoint_types(db: DbOrTx): Promise<number> {
  const all = sql`array[${sql.join(
    EVENT_TYPES.map((t) => sql`${t}`),
    sql`, `
  )}]::text[]`;
  const short = await db
    .select({
      id: endpoints.id,
      npo_id: endpoints.npo_id,
      url: endpoints.url,
      types: endpoints.event_types,
      label: hosted_sites.label,
    })
    .from(endpoints)
    .innerJoin(hosted_sites, eq(hosted_sites.npo_id, endpoints.npo_id))
    .where(sql`not (${endpoints.event_types} @> ${all})`);
  let changed = 0;
  for (const e of short) {
    if (e.url !== events_url(e.label)) continue;
    const types = [...new Set([...e.types, ...EVENT_TYPES])];
    const r = await update_endpoint(db, e.npo_id, e.id, { types });
    if (r.ok) changed++;
  }
  return changed;
}

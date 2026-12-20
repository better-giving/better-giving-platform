import { and, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import { base_url } from "../env";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import { site_host } from "./label";

export interface IHostedSite {
  label: string;
  host: string;
  /** where donors give: the nonprofit's own site */
  url: string;
}

const to_site = (label: string): IHostedSite => ({
  label,
  host: site_host(label),
  url: `https://${site_host(label)}`,
});

/** a site takes gifts once it is live and its event endpoint passed its test */
const is_ready = and(
  eq(hosted_sites.state, "live"),
  isNotNull(hosted_sites.ready_at)
);

/** the nonprofit's site while it is hosted and ready, else null: no row, or a
 * row still being set up, paused or failed, is not hosted yet */
export async function hosted_site_of(
  db: DbOrTx,
  npo_id: number
): Promise<IHostedSite | null> {
  const [row] = await db
    .select({ label: hosted_sites.label })
    .from(hosted_sites)
    .where(and(eq(hosted_sites.npo_id, npo_id), is_ready));
  return row ? to_site(row.label) : null;
}

/** `hosted_site_of` by the site's label */
export async function hosted_site_by_label(
  db: DbOrTx,
  label: string
): Promise<IHostedSite | null> {
  const [row] = await db
    .select({ label: hosted_sites.label })
    .from(hosted_sites)
    .where(and(eq(hosted_sites.label, label), is_ready));
  return row ? to_site(row.label) : null;
}

/** `hosted_site_of` for a list: only hosted, ready nonprofits have an entry */
export async function hosted_sites_of(
  db: DbOrTx,
  npo_ids: number[]
): Promise<Map<number, IHostedSite>> {
  if (npo_ids.length === 0) return new Map();
  const rows = await db
    .select({ npo_id: hosted_sites.npo_id, label: hosted_sites.label })
    .from(hosted_sites)
    .where(and(inArray(hosted_sites.npo_id, npo_ids), is_ready));
  return new Map(rows.map((r) => [r.npo_id, to_site(r.label)]));
}

/** keeps a nonprofit out of a public list while it has a site that is not
 * hosted and ready yet. a nonprofit with no site row passes */
export const not_awaiting_site = (): SQL =>
  sql`not exists (select 1 from ${hosted_sites} where ${hosted_sites.npo_id} = ${npos.id} and not (${hosted_sites.state} = 'live' and ${hosted_sites.ready_at} is not null))`;

/** true while the nonprofit has no hosted-site row in any state. a hosted
 * nonprofit takes gifts on its own site and its data leaves Platform at
 * cutover, so it never joins a shared fund */
export const not_hosted = (): SQL =>
  sql`not exists (select 1 from ${hosted_sites} where ${hosted_sites.npo_id} = ${npos.id})`;

/** the nonprofit can be picked for a shared fund: it opted in and is not hosted */
export const fund_open = (): SQL<boolean> =>
  sql<boolean>`(${npos.fund_opt_in} and ${not_hosted()})`;

/** where a donor gives to the nonprofit: its own site when hosted and ready,
 * else Platform's donate page */
export const donate_url_of = (
  npo_id: number,
  site: IHostedSite | undefined | null
) => site?.url ?? `${base_url}/donate/${npo_id}`;

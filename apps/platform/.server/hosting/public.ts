import { and, eq, isNotNull } from "drizzle-orm";
import { base_url } from "../env";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites } from "../pg/schema/hosted-sites";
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

/** the site with this label while it is hosted and ready, else null: no row,
 * or a row still being set up, paused or failed, is not hosted yet */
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

/** where a donor gives to the nonprofit: Platform's donate page */
export const donate_url_of = (npo_id: number) => `${base_url}/donate/${npo_id}`;

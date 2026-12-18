import { sql } from "drizzle-orm";
import type { DbOrTx } from "../pg/queries/helpers";
import {
  HostingError,
  HostingOffError,
  type IHostingClient,
  type IRelease,
  type ITenant,
  scrub,
} from "./client";
import {
  attempt_in_flight,
  get_site,
  list_sites,
  record_answer,
  type SitePatch,
  type SiteRow,
} from "./registry";

const need = (hosting: IHostingClient | null): IHostingClient => {
  if (!hosting) throw new HostingOffError();
  return hosting;
};

/** what hosting's report of a tenant writes onto its row */
export const from_tenant = (t: ITenant) => ({
  state: t.state,
  version: t.version,
  migration: t.migration,
  release_id: t.release_id,
  last_error: t.error ? scrub(`${t.error.code}: ${t.error.message}`) : null,
  refreshed_at: sql`now()`,
});

/** hosting's answer, written over the row. a site hosting no longer knows, or
 * whose label hosting holds for another nonprofit, is marked failed with that
 * error and kept; a creation attempt inside its lease is left as it is unless
 * hosting reports its tenant. a write that landed on the row while hosting was
 * asked is newer than the answer and stands; the row is returned as it now
 * is. null when the nonprofit has no site; a retryable hosting error is thrown
 * and leaves the row as it was */
export async function refresh_site(
  db: DbOrTx,
  hosting: IHostingClient | null,
  npo_id: number
): Promise<SiteRow | null> {
  const client = need(hosting);
  const site = await get_site(db, npo_id);
  if (!site) return null;
  // a site not yet asked for has nothing at hosting to read
  if (site.state === "requested") return site;
  let tenant: ITenant | null = null;
  let patch: SitePatch;
  try {
    tenant = await client.get_tenant(site.label);
    patch = answer_patch(site, tenant);
  } catch (err) {
    if (!(err instanceof HostingError) || err.retryable) throw err;
    patch = { last_error: err.message, refreshed_at: sql`now()` };
  }
  if (await unreported_attempt(db, site, tenant)) return site;
  return (await record_answer(db, site, patch)) ?? (await get_site(db, npo_id));
}

/** a creation attempt inside its lease that hosting did not report: its
 * put_tenant may still be out, and writing the row would end the lease and let
 * the next provision revoke the key in flight */
const unreported_attempt = async (
  db: DbOrTx,
  site: SiteRow,
  tenant: ITenant | null
) => !tenant && site.state === "creating" && attempt_in_flight(db, site);

/** what hosting's answer for `site` writes onto its row */
export const answer_patch = (
  site: SiteRow,
  tenant: ITenant | null
): SitePatch => {
  if (!tenant) return failed("not_found: hosting does not know this site");
  if (tenant.npo_id !== site.npo_id) {
    return failed(
      "label_taken: hosting holds that label for another nonprofit"
    );
  }
  return from_tenant(tenant);
};

const failed = (last_error: string): SitePatch => ({
  state: "failed",
  last_error,
  // a replacement tenant must finish endpoint setup again
  ready_at: null,
  // a replacement tenant's create answer carries fresh links
  join_links_sealed: null,
  refreshed_at: sql`now()`,
});

export interface IRefreshAll {
  /** sites hosting answered for */
  updated: number;
  /** sites hosting no longer knows or holds for another nonprofit, now failed */
  missing: number;
}

/** pages through every tenant hosting lists and writes each one's answer onto
 * its row. a row with no tenant in the listing is marked failed, never
 * deleted, unless it is a creation attempt inside its lease, which is left as
 * it is and counts in neither total; a tenant with no row is left alone. rows
 * are read before the listing, so a row written since (a provision going live
 * mid-listing) is newer than the listing, is left as it is, and counts in
 * neither total */
export async function refresh_all(
  db: DbOrTx,
  hosting: IHostingClient | null
): Promise<IRefreshAll> {
  const client = need(hosting);
  const sites = await list_sites(db);
  const seen = new Map<string, ITenant>();
  let cursor: string | undefined;
  do {
    const page = await client.list_tenants({ cursor, limit: 100 });
    for (const t of page.items) seen.set(t.label, t);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);

  const out: IRefreshAll = { updated: 0, missing: 0 };
  for (const site of sites) {
    if (site.state === "requested") continue;
    const tenant = seen.get(site.label) ?? null;
    if (await unreported_attempt(db, site, tenant)) continue;
    const patch = answer_patch(site, tenant);
    if (!(await record_answer(db, site, patch))) continue;
    if (patch.state === "failed") out.missing += 1;
    else out.updated += 1;
  }
  return out;
}

/** null when hosting does not know the release */
export async function read_release(
  hosting: IHostingClient | null,
  release_id: string
): Promise<IRelease | null> {
  return need(hosting).get_release(release_id);
}

/** the release in state `stopped`; a repeat, or a completed release, answers
 * unchanged. null when hosting does not know it */
export async function stop_release(
  hosting: IHostingClient | null,
  release_id: string
): Promise<IRelease | null> {
  try {
    return await need(hosting).stop_release(release_id);
  } catch (err) {
    if (err instanceof HostingError && err.status === 404) return null;
    throw err;
  }
}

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
import { get_site, list_sites, type SiteRow, update_site } from "./registry";

const need = (hosting: IHostingClient | null): IHostingClient => {
  if (!hosting) throw new HostingOffError();
  return hosting;
};

const from_tenant = (t: ITenant) => ({
  state: t.state,
  version: t.version,
  migration: t.migration,
  release_id: t.release_id,
  last_error: t.error ? scrub(`${t.error.code}: ${t.error.message}`) : null,
  refreshed_at: sql`now()`,
});

/** hosting's answer, written over the row. a site hosting no longer knows is
 * marked failed with that error and kept. null when the nonprofit has no site;
 * a retryable hosting error is thrown and leaves the row as it was */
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
  try {
    const tenant = await client.get_tenant(site.label);
    if (!tenant) return await mark_unknown(db, site);
    if (tenant.npo_id !== npo_id) {
      return await update_site(db, npo_id, {
        state: "failed",
        last_error:
          "label_taken: hosting holds that label for another nonprofit",
        refreshed_at: sql`now()`,
      });
    }
    return await update_site(db, npo_id, from_tenant(tenant));
  } catch (err) {
    if (err instanceof HostingError && !err.retryable) {
      return await update_site(db, npo_id, {
        last_error: err.message,
        refreshed_at: sql`now()`,
      });
    }
    throw err;
  }
}

const mark_unknown = (db: DbOrTx, site: SiteRow) =>
  update_site(db, site.npo_id, {
    state: "failed",
    last_error: "not_found: hosting does not know this site",
    refreshed_at: sql`now()`,
  });

export interface IRefreshAll {
  /** sites hosting answered for */
  updated: number;
  /** sites hosting no longer knows, now failed */
  missing: number;
}

/** pages through every tenant hosting lists and writes each one's answer onto
 * its row. a row with no tenant in the listing is marked failed, never
 * deleted; a tenant with no row is left alone */
export async function refresh_all(
  db: DbOrTx,
  hosting: IHostingClient | null
): Promise<IRefreshAll> {
  const client = need(hosting);
  const seen = new Map<string, ITenant>();
  let cursor: string | undefined;
  do {
    const page = await client.list_tenants({ cursor, limit: 100 });
    for (const t of page.items) seen.set(t.label, t);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);

  const out: IRefreshAll = { updated: 0, missing: 0 };
  for (const site of await list_sites(db)) {
    if (site.state === "requested") continue;
    const tenant = seen.get(site.label);
    if (!tenant || tenant.npo_id !== site.npo_id) {
      await mark_unknown(db, site);
      out.missing += 1;
      continue;
    }
    await update_site(db, site.npo_id, from_tenant(tenant));
    out.updated += 1;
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

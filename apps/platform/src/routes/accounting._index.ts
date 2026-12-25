import { href } from "react-router";
import { qb_site_cookie } from "#/.server/cookie";
import { is_valid_label } from "$/hosting/label";
import { hosted_site_by_label } from "$/hosting/public";
import { db } from "$/pg/db";
import type { Route } from "./+types/accounting._index";

/** Intuit takes one launch and one reconnect address for the whole app, and
 * every hosted site has its own QuickBooks page. Both are this route: the
 * browser goes on to the QuickBooks page of the site it last connected from,
 * which `accounting.callback` remembers. A browser with no such site goes to
 * the login, which sends a member of one nonprofit on to that nonprofit.
 * Intuit's query (`realmId`) is dropped. The path leaves out "quickbooks":
 * Intuit's terms bar its marks from an app's own addresses. */
const to = (location: string) =>
  new Response(null, {
    status: 303,
    headers: { "cache-control": "no-store", location },
  });

export const loader = async ({ request }: Route.LoaderArgs) => {
  const label: unknown = await qb_site_cookie.parse(
    request.headers.get("cookie")
  );
  if (typeof label !== "string" || !is_valid_label(label)) {
    return to(href("/login"));
  }

  const site = await hosted_site_by_label(db, label);
  return to(
    site ? `${site.url}/admin/integrations/quickbooks` : href("/login")
  );
};

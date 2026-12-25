import { qb_site_cookie } from "#/.server/cookie";
import { is_valid_label } from "$/hosting/label";
import { hosted_site_by_label } from "$/hosting/public";
import { db } from "$/pg/db";
import type { Route } from "./+types/quickbooks.callback";

/** Intuit accepts only exact redirect URIs, so every hosted site's QuickBooks
 * connection returns here. `state` is `<label>.<opaque>`: the label names the
 * site, and the browser goes on to that site's own callback with the query
 * exactly as Intuit sent it (`code`, `state`, `realmId`, or `error`). The site
 * checks the rest of `state` and exchanges the code; nothing here reads,
 * keeps or logs them. The target host comes only from the site's row and the
 * site domain, never from the request. The browser keeps the site's label in a
 * cookie, so `/quickbooks` can send it back to the same site. */

const PRIVATE = {
  "cache-control": "no-store",
  // the query carries the authorization code
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex",
};

/** the label before the first `.`; the opaque part may hold more dots */
const label_of = (state: string | null): string | null => {
  const dot = state ? state.indexOf(".") : -1;
  return state && dot > 0 ? state.slice(0, dot) : null;
};

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>QuickBooks wasn't connected</title>
</head>
<body>
<h1>QuickBooks wasn't connected</h1>
<p>QuickBooks sent you here, but we couldn't match you to a site that's live right now. Go back to your site and connect QuickBooks again. If this keeps happening, contact support.</p>
</body>
</html>
`;

const refused = (status: 400 | 404) =>
  new Response(PAGE, {
    status,
    headers: { ...PRIVATE, "content-type": "text/html; charset=utf-8" },
  });

export const loader = async ({ request }: Route.LoaderArgs) => {
  const url = new URL(request.url);
  const label = label_of(url.searchParams.get("state"));
  if (!label || !is_valid_label(label)) return refused(400);

  const site = await hosted_site_by_label(db, label);
  if (!site) return refused(404);

  return new Response(null, {
    status: 303,
    headers: {
      ...PRIVATE,
      location: `${site.url}/quickbooks/callback${url.search}`,
      "set-cookie": await qb_site_cookie.serialize(site.label),
    },
  });
};

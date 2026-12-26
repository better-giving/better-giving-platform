import { href } from "react-router";
import { plain_page } from "#/.server/plain-page";

/** Intuit sends the browser here after someone disconnects the app inside
 * QuickBooks. The page only says so: anyone can open this address with any
 * `realmId`, so nothing here reads it or changes a connection. The site finds
 * out from Intuit itself. */
export const loader = () =>
  new Response(
    plain_page(
      "QuickBooks is disconnected",
      `<p>Your site can't send new entries to QuickBooks until you connect it again. Entries already in QuickBooks stay there.</p>
<p><a href="${href("/accounting")}">Go to your site to reconnect</a></p>`
    ),
    {
      headers: {
        "cache-control": "no-store",
        "content-type": "text/html; charset=utf-8",
        // the query can carry the company id
        "referrer-policy": "no-referrer",
        "x-robots-tag": "noindex",
      },
    }
  );

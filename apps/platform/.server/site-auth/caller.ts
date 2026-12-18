import { site_user_id } from "@/site-pages";
import type { DbOrTx } from "../pg/queries/helpers";
import { user_reaches_npo } from "../pg/queries/npo-access";
import { read_site_session } from "./session";

/** who a route outside the admin layout answers to when the bank form calls
 * it (the Wise lookups, the statement upload). the layout's rule, so the form
 * and the banking post agree on who is acting: an account that reaches the
 * page's nonprofit goes as itself, and otherwise a live site session for that
 * nonprofit does, as the stand-in user it is there. `page_npo` is the page the
 * call came from (`page_npo_of`): a page that is not an admin page is no page of
 * the site's, so an account acts there, and with nothing to go by the site's
 * own nonprofit stands in for it. null when neither is there */
export async function bank_form_caller(
  db: DbOrTx,
  request: Request,
  user: { id: string; role?: string | null } | undefined,
  page_npo: number | null | undefined,
  now = new Date()
): Promise<
  | { who: "account"; id: string }
  | { who: "site"; id: string; npo_id: number; email: string }
  | null
> {
  // null with no site cookie, and no query then
  const site = await read_site_session(db, request, now);
  if (!site) return user ? { who: "account", id: user.id } : null;
  if (user && page_npo === null) return { who: "account", id: user.id };
  const target = page_npo ?? site.npo_id;
  if (
    user &&
    (user.role === "admin" ||
      // a site session for another nonprofit is no use on this page
      site.npo_id !== target ||
      (await user_reaches_npo(db, user.id, target)))
  ) {
    return { who: "account", id: user.id };
  }
  return {
    who: "site",
    id: site_user_id(site),
    npo_id: site.npo_id,
    email: site.email,
  };
}

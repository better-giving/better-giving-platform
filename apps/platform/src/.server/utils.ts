import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  Params,
} from "react-router";
import { safeParse } from "valibot";
import { get_session, to_auth } from "#/.server/auth";
import { resp } from "@/helpers/https";
import { $int_gte1 } from "@/npo/schema";
import { has_site_cookie, site_user_id } from "@/site-pages";
import { db } from "$/pg/db";
import { user_reaches_npo } from "$/pg/queries/npo-access";

interface IChecked {
  req: Request;
  params: Params<string>;
  id: number;
  email: string;
  user_id: string;
  is_admin: boolean;
}

/** the check for an api route that serves a nonprofit's admin data. an account
 * that reaches the nonprofit passes. a person signed in through the nonprofit's
 * hosted site passes only on a route that opts in with `site`, for their own
 * nonprofit: it is for a read one of the site's own pages makes, and nothing
 * else (donors, members) lets them in */
export const admin_checks = async (
  { request, params, url }: LoaderFunctionArgs | ActionFunctionArgs,
  opts: { site?: boolean } = {}
): Promise<Response | IChecked> => {
  const p = safeParse($int_gte1, params.id);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const id = p.output;
  const { user } = await get_session(request);
  // the admin layout's rule: an account that reaches the nonprofit goes as
  // itself, and otherwise a live site session does
  if (opts.site && (!user || has_site_cookie(request))) {
    // loaded here: the session code uses node:crypto, and a browser-mode test
    // that imports this module must not pull it in
    const { read_site_session } = await import("$/site-auth/session");
    const site = await read_site_session(db, request);
    const as_account =
      user &&
      (user.role === "admin" || (await user_reaches_npo(db, user.id, id)));
    if (site && !as_account) {
      if (site.npo_id !== id) return resp.status(403);
      return {
        req: request,
        params,
        id,
        email: site.email,
        user_id: site_user_id(site),
        is_admin: false,
      };
    }
  }
  if (!user) return to_auth(url);

  if (user.role !== "admin") {
    if (!(await user_reaches_npo(db, user.id, id))) return resp.status(403);
  }

  return {
    req: request,
    params,
    id,
    email: user.email,
    user_id: user.id,
    is_admin: user.role === "admin",
  };
};

export const is_resp = (x: any): x is Response => x instanceof Response;

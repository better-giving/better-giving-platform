import { type ActionFunction, href, redirect } from "react-router";
import { auth } from "#/.server/auth";
import { login_url } from "#/helpers/login-url";
import { safe_redirect } from "@/helpers/safe-redirect";
import { db } from "$/pg/db";
import {
  clear_session_cookie,
  delete_site_session,
  token_of,
} from "$/site-auth/session";

/** `redirect` from the form, else the query: where to sign back in to */
const asked_return = async (request: Request, url: URL) => {
  const form = await request.formData().catch(() => null);
  const field = form?.get("redirect");
  if (typeof field === "string") return field;
  return url.searchParams.get("redirect");
};

export const action: ActionFunction = async ({ request, url }) => {
  const back = safe_redirect(await asked_return(request, url), null);
  const to = back ? login_url(back) : href("/marketplace");

  // a session through a hosted site goes with the rest: its row is deleted and
  // its cookie cleared, whether or not there is an account session too. a
  // request that carries no site cookie has none to clear
  const headers = new Headers();
  if (token_of(request)) {
    await delete_site_session(db, request);
    headers.append("set-cookie", clear_session_cookie(url));
  }

  const session = await auth.api.getSession({ headers: request.headers });
  // already signed out (another tab): same destination, no account cookie to
  // clear (a site clear above still goes out)
  // not to_auth: its sign-in returns to /logout, which has no loader
  if (!session) return redirect(to, { headers });

  const res = await auth.api.signOut({
    headers: request.headers,
    asResponse: true,
  });
  for (const cookie of res.headers.getSetCookie()) {
    headers.append("set-cookie", cookie);
  }
  return redirect(to, { headers });
};

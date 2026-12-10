import { href } from "react-router";
import { base_url } from "$/env";
import { db } from "$/pg/db";
import { finish_sign_in } from "$/site-auth/flow";
import type { Route } from "./+types/auth.site.callback";

/** where the site sends the person back with its code. an admitted person
 * gets the site session and lands on their allowed page; one the site's list
 * does not admit, or a flow that did not finish, is sent to the sign-in page
 * with what to say */
export const loader = async ({ request, url }: Route.LoaderArgs) => {
  const done = await finish_sign_in({ db, base_url }, request);
  const headers = new Headers();
  for (const c of done.cookies) headers.append("set-cookie", c);

  if (done.kind === "signed_in") {
    headers.set("location", done.to);
    return new Response(null, { status: 302, headers });
  }
  const back = new URL(href("/login"), url);
  if (done.kind === "denied") {
    back.searchParams.set("site", done.label);
    back.searchParams.set("site_denied", done.reason);
  } else {
    back.searchParams.set("site_error", "failed");
  }
  headers.set("location", back.toString());
  return new Response(null, { status: 302, headers });
};

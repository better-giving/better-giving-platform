import { href } from "react-router";
import { base_url } from "$/env";
import { db } from "$/pg/db";
import { begin_sign_in } from "$/site-auth/flow";
import type { Route } from "./+types/auth.site.$label";

/** the way in from a site ("Sign in to better.giving") and from the sign-in
 * page's hosted-site step: sends the person to the site's own sign-in. `next`
 * is a path inside that nonprofit's allowed pages, else its landing */
export const loader = async ({ params, url }: Route.LoaderArgs) => {
  const begun = await begin_sign_in(
    { db, base_url },
    { label: params.label, next: url.searchParams.get("next"), url }
  );
  if (begun.kind === "redirect") {
    return new Response(null, {
      status: 302,
      headers: { location: begun.to, "set-cookie": begun.cookie },
    });
  }
  const back = new URL(href("/login"), url);
  back.searchParams.set("site_error", begun.kind);
  return Response.redirect(back.toString(), 302);
};

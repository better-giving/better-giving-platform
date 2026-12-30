import { redirect } from "react-router";
import { moved } from "#/helpers/moved";
import { org_href } from "#/helpers/org-href";
import { npo_id } from "#/pages/marketplace/npo-id";
import { report_error } from "@/errors/report";
import { hosted_site_of } from "$/hosting/public";
import { db } from "$/pg/db";
import { npo_by_slug, npo_get } from "$/pg/queries/npo";
import type { Route } from "./+types/route";

const PRIVATE = { "cache-control": "private, no-store" };

/** redirects /marketplace/<slug|id> to the nonprofit's hosted site or /org/<slug|id> */
export const loader = async ({ params, request, url }: Route.LoaderArgs) => {
  const id = npo_id(params.id);
  const { search } = url;
  // looked up, not forwarded: a 301 to a 404 is cached as permanent
  const npo = await (typeof id === "number" ? npo_get(id) : npo_by_slug(id));
  if (!npo || npo.active === false) {
    throw new Response(null, { status: 404 });
  }
  request.signal.throwIfAborted();
  // a ready hosted site owns this nonprofit's public address even while its
  // platform profile is unpublished
  let site = null;
  try {
    site = await hosted_site_of(db, npo.id);
  } catch (err) {
    if (!request.signal.aborted) report_error(err, { endow_id: npo.id });
  }
  request.signal.throwIfAborted();
  if (site) {
    return redirect(site.url, { status: 302, headers: PRIVATE });
  }
  // the 301 below is public and cached a day: an unpublished org's slug stays unnamed (its admins use /org/<id>)
  if (!npo.published) {
    throw new Response(null, { status: 404, headers: PRIVATE });
  }
  return moved(`${org_href(npo)}${search}`);
};

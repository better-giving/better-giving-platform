import { href, redirect } from "react-router";
import { npo_id } from "#/pages/marketplace/npo-id";
import { report_error } from "@/errors/report";
import { hosted_site_of } from "$/hosting/public";
import { db } from "$/pg/db";
import { npo_by_slug, npo_get } from "$/pg/queries/npo";
import type { Route } from "./+types/route";

const PRIVATE = { "cache-control": "private, no-store" };

export const loader = async ({ params, request, url }: Route.LoaderArgs) => {
  const id = npo_id(params.id);
  const npo = await (typeof id === "number" ? npo_get(id) : npo_by_slug(id));
  if (npo && npo.active !== false) {
    request.signal.throwIfAborted();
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
  }
  return redirect(`${href("/org/:org", { org: params.id })}${url.search}`, {
    status: 302,
    headers: PRIVATE,
  });
};

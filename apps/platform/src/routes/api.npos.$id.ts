import * as v from "valibot";
import { api_error } from "@/helpers/api-error";
import { resp } from "@/helpers/https";
import { npo_ref } from "@/npo/schema";
import { donate_url_of, hosted_site_of } from "$/hosting/public";
import { db } from "$/pg/db";
import { npo_by_slug, npo_get, npo_public } from "$/pg/queries/npo";
import { public_api_route, read_only } from "$/public-api";
import type { Route } from "./+types/api.npos.$id";

const cache = "public, s-maxage=60, stale-while-revalidate=300";

export const loader = public_api_route(async ({ params }: Route.LoaderArgs) => {
  const p1 = v.safeParse(npo_ref, params.id);
  if (p1.issues) return api_error("invalid_request", p1.issues[0].message);
  const id = p1.output;
  const npo =
    typeof id === "number" ? await npo_get(id) : await npo_by_slug(id);
  if (!npo || npo.active === false) {
    return api_error("not_found", "No nonprofit has this id.");
  }
  const site = await hosted_site_of(db, npo.id);
  return resp.json(
    { ...npo_public(npo), donate_url: donate_url_of(npo.id, site) },
    200,
    { "cache-control": cache }
  );
});

export const action = read_only;

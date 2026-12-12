import { href, redirect } from "react-router";
import { get_session, to_auth } from "#/.server/auth";
import { search } from "@/helpers/https";
import { db } from "$/pg/db";
import { reachable_npos } from "$/pg/queries/npo-access";
import type { Route } from "./+types/route";

/** signed-in nonprofit admins land on Campaigns → New; everyone else is sent on */
export async function campaign_new_target(request: Request, url: URL) {
  const { user } = await get_session(request);
  if (!user) return to_auth(url);
  // the same reach as the org switcher: a membership row, or a hosted site's list
  const rows = (await reachable_npos(db, user.id)).sort(
    (a, b) => a.npo_id - b.npo_id
  );
  const { npo } = search(url);
  const requested = Number(npo);
  const match = rows.find((r) => r.npo_id === requested);
  const id = match?.npo_id ?? rows[0]?.npo_id;
  if (!id) return redirect(href("/marketplace"), 302);
  return redirect(href("/admin/:id/campaigns/new", { id: String(id) }), 302);
}

export const loader = ({ request, url }: Route.LoaderArgs) =>
  campaign_new_target(request, url);

export const action = ({ request, url }: Route.ActionArgs) =>
  campaign_new_target(request, url);

import { open_key, partner_route } from "$/partner/gate";
import { problem } from "$/partner/problem";
import { read_recurring } from "$/partner/recurring";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.recurring_.$id";

export const loader = partner_route(
  async ({ request, params, context }: Route.LoaderArgs) => {
    const live = await open_key(db, request, "read", context);
    if (live instanceof Response) return live;
    return read_recurring(db, live.npo_id, params.id);
  }
);

export const action = partner_route(async () => problem("not_found"));

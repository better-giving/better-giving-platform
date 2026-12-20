import { resp } from "@/helpers/https";
import { open_key, partner_route } from "$/partner/gate";
import {
  HISTORY_MAX,
  history_cursor,
  history_next,
  history_page,
} from "$/partner/history";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.history";

const invalid = (path: "limit" | "cursor", message: string) =>
  problem("invalid_request", { errors: [{ path, message }] });

/** `GET /history?cursor=&limit=`: the key's own nonprofit's whole savings,
 * investments and payout history, oldest first, for a site's first import or
 * to fill in event types it skipped */
export const loader = partner_route(
  async ({ request, context }: Route.LoaderArgs) => {
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;
    const params = new URL(request.url).searchParams;
    const l = params.get("limit");
    let limit = HISTORY_MAX;
    if (l !== null) {
      if (!/^\d{1,3}$/.test(l) || +l < 1 || +l > HISTORY_MAX) {
        return invalid(
          "limit",
          `must be a whole number from 1 to ${HISTORY_MAX}`
        );
      }
      limit = +l;
    }
    const c = params.get("cursor");
    const after = c === null ? null : history_cursor(c);
    if (c !== null && !after) {
      return invalid("cursor", "must be a next_cursor this endpoint returned");
    }
    const page = await history_page(db, live.npo_id, after, limit);
    return resp.json(
      { items: page.items, next_cursor: history_next(page.next) },
      200,
      { "cache-control": "no-store" }
    );
  }
);

export const action = partner_route(async () => problem("not_found"));

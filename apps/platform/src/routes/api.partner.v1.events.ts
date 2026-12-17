import * as v from "valibot";
import { resp } from "@/helpers/https";
import { events_pull, PULL_MAX } from "$/partner/events";
import { open_key, partner_route } from "$/partner/gate";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.events";

const digits = (max: number) =>
  v.pipe(
    v.string(),
    v.regex(/^\d{1,15}$/),
    v.transform(Number),
    v.maxValue(max)
  );

const Query = v.object({
  after: v.optional(digits(Number.MAX_SAFE_INTEGER), "0"),
  limit: v.optional(v.pipe(digits(PULL_MAX), v.minValue(1)), String(PULL_MAX)),
});

/** `GET /events?after=&limit=`: the key's own nonprofit's events in `seq`
 * order, the pull behind the push */
export const loader = partner_route(
  async ({ request, context }: Route.LoaderArgs) => {
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;
    const params = new URL(request.url).searchParams;
    const parsed = v.safeParse(Query, {
      after: params.get("after") ?? undefined,
      limit: params.get("limit") ?? undefined,
    });
    if (!parsed.success) {
      return problem("invalid_request", {
        errors: parsed.issues.map((i) => ({
          path: i.path?.map((p) => String(p.key)).join(".") ?? "",
          message: i.message,
        })),
      });
    }
    const r = await events_pull(
      db,
      live.npo_id,
      parsed.output.after,
      parsed.output.limit
    );
    if (r.expired) {
      return problem("cursor_expired", {
        detail: `Events before this cursor are no longer kept, or this cursor is past the newest event (seq ${r.newest_seq}). Read readiness and the payments you track, then pull from the start.`,
      });
    }
    return resp.json({ events: r.events, next_cursor: r.next_cursor }, 200, {
      "cache-control": "no-store",
    });
  }
);

export const action = partner_route(async () => problem("not_found"));

import * as v from "valibot";
import { resp } from "@/helpers/https";
import { open_key, partner_route } from "$/partner/gate";
import { problem } from "$/partner/problem";
import { LOG_MAX, list_deliveries } from "$/partner/webhook-deliveries";
import { failure, NO_STORE } from "$/partner/webhook-http";
import { db } from "$/pg/db";
import { WEBHOOK_RESULTS } from "$/pg/schema/partner";
import type { Route } from "./+types/api.partner.v1.webhook-endpoints_.$id.deliveries";

const Query = v.object({
  result: v.optional(v.picklist(WEBHOOK_RESULTS)),
  limit: v.optional(
    v.pipe(
      v.string(),
      v.regex(/^\d{1,3}$/),
      v.transform(Number),
      v.minValue(1),
      v.maxValue(LOG_MAX)
    )
  ),
  cursor: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
});

/** `GET /webhook-endpoints/{id}/deliveries?result=&limit=&cursor=`: the
 * endpoint's log, newest event first */
export const loader = partner_route(
  async ({ request, params, context }: Route.LoaderArgs) => {
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;
    const q = new URL(request.url).searchParams;
    const parsed = v.safeParse(Query, {
      result: q.get("result") ?? undefined,
      limit: q.get("limit") ?? undefined,
      cursor: q.get("cursor") ?? undefined,
    });
    if (!parsed.success) {
      return problem("invalid_request", {
        errors: parsed.issues.map((i) => ({
          path: v.getDotPath(i) ?? "",
          message: i.message,
        })),
      });
    }
    const r = await list_deliveries(db, live.npo_id, params.id, parsed.output);
    if (!r.ok) return failure(r);
    return resp.json(
      { deliveries: r.deliveries, next_cursor: r.next_cursor },
      200,
      NO_STORE
    );
  }
);

export const action = partner_route(async () => problem("not_found"));

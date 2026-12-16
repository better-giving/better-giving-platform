import { getDotPath, safeParse } from "valibot";
import { open_key, partner_route } from "$/partner/gate";
import { recurring_request } from "$/partner/payment-schema";
import { create_recurring, idempotency_key_of } from "$/partner/payments";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.recurring";

export const loader = partner_route(async () => problem("not_found"));

export const action = partner_route(
  async ({ request, context }: Route.ActionArgs) => {
    if (request.method !== "POST") return problem("not_found");
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;
    const idem = idempotency_key_of(request);
    if (idem instanceof Response) return idem;

    const body = await request.json().catch(() => undefined);
    if (body === undefined) {
      return problem("invalid_request", { detail: "The body is not JSON." });
    }
    const parsed = safeParse(recurring_request, body);
    if (parsed.issues) {
      return problem("invalid_request", {
        errors: parsed.issues.map((i) => ({
          path: getDotPath(i) ?? "",
          message: i.message,
        })),
      });
    }

    return create_recurring(db, live.npo_id, parsed.output, idem);
  }
);

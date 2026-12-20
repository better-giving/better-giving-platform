import { safeParse } from "valibot";
import { npo_update } from "@/npo/schema";
import { no_store } from "$/partner/dashboard/page";
import { allocation_row } from "$/partner/dashboard/rows";
import { AllocationBody, read_body } from "$/partner/dashboard/writes";
import { partner_route } from "$/partner/gate";
import { open_member } from "$/partner/member-gate";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { npo_update as npo_update_db } from "$/pg/queries/npo";
import type { Route } from "./+types/api.partner.v1.dashboard_.allocation";

/** the page's keys back under the names this body uses, in its order, so a
 * refusal names the fields the caller sent */
const FIELD_OF = {
  cash: "grants_pct",
  liq: "savings_pct",
  lock: "investments_pct",
} as const;

export const loader = partner_route(async () => problem("not_found"));

/** the gift split a person signed in through the site may set: the page's
 * own schema and the same npo update its save action uses, with the member
 * passed as the actor, as the page passes its signed-in user (the update's
 * audit context records status changes, not this one) */
export const action = partner_route(
  async ({ request, context }: Route.ActionArgs) => {
    if (request.method !== "PUT") return problem("not_found");
    const m = await open_member(db, request, "list_write", context);
    if (m instanceof Response) return m;

    const body = await read_body(request, AllocationBody);
    if (body instanceof Response) return body;

    const p = safeParse(npo_update, {
      allocation: {
        cash: body.grants_pct,
        liq: body.savings_pct,
        lock: body.investments_pct,
      },
    });
    if (p.issues || p.output.allocation === undefined) {
      const keyed = new Set(p.issues?.map((i) => i.path?.at(-1)?.key));
      const errors = Object.entries(FIELD_OF)
        .filter(([key]) => keyed.has(key))
        .map(([, path]) => ({ path, message: "is not valid" }));
      // the page's own message: the shape above has already made every value
      // a whole number, so the most it can quote is the caller's own integer
      return problem("unprocessable", {
        detail: p.issues?.[0]?.message,
        ...(errors.length > 0 && { errors }),
      });
    }

    await npo_update_db(
      db,
      m.npo_id,
      { allocation: p.output.allocation },
      { actor: m.member.email, source: "partner:dashboard:allocation" }
    );
    return no_store({ allocation: allocation_row(p.output.allocation) });
  }
);

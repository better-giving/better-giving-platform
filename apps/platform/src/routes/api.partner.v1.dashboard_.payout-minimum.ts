import { safeParse } from "valibot";
import { min_payout_amount, npo_update } from "@/npo/schema";
import { usd_minor } from "$/connector/money";
import { no_store } from "$/partner/dashboard/page";
import { PayoutMinimumBody, read_body } from "$/partner/dashboard/writes";
import { partner_route } from "$/partner/gate";
import { open_member } from "$/partner/member-gate";
import { below_minimum, problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { npo_update as npo_update_db } from "$/pg/queries/npo";
import type { Route } from "./+types/api.partner.v1.dashboard_.payout-minimum";

export const loader = partner_route(async () => problem("not_found"));

/** the payout threshold a person signed in through the site may set: the
 * dashboard's own rule, through the same npo update its page action uses,
 * with the member passed as the actor, as the page passes its signed-in
 * user (the update's audit context records status changes, not this one) */
export const action = partner_route(
  async ({ request, context }: Route.ActionArgs) => {
    if (request.method !== "PUT") return problem("not_found");
    const m = await open_member(db, request, "list_write", context);
    if (m instanceof Response) return m;

    const body = await read_body(request, PayoutMinimumBody);
    if (body instanceof Response) return body;

    // the page's own schema carries the floor: that floor is its only refusal here
    const p = safeParse(npo_update, {
      payout_minimum: body.minimum_minor / 100,
    });
    if (p.issues || p.output.payout_minimum === undefined) {
      return below_minimum(usd_minor(min_payout_amount));
    }

    await npo_update_db(
      db,
      m.npo_id,
      { payout_minimum: p.output.payout_minimum },
      { actor: m.member.email, source: "partner:dashboard:payout-minimum" }
    );
    return no_store({ payout_minimum_minor: body.minimum_minor });
  }
);

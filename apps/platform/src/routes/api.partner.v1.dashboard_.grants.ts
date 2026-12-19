import { no_store, page_query } from "$/partner/dashboard/page";
import { grant_row, owed_row } from "$/partner/dashboard/rows";
import { partner_route } from "$/partner/gate";
import { open_member } from "$/partner/member-gate";
import { problem } from "$/partner/problem";
import { grants_with_deductions } from "$/payouts/grant-lines";
import { db } from "$/pg/db";
import { npo_owed_history } from "$/pg/queries/owed-history";
import { npo_settlements } from "$/pg/queries/payout";
import type { Route } from "./+types/api.partner.v1.dashboard_.grants";

/** the grants page: grants a page at a time, each with its run's deductions;
 * the first page adds what the nonprofit owed and how it was recovered */
export const loader = partner_route(
  async ({ request, context }: Route.LoaderArgs) => {
    const m = await open_member(db, request, "read", context);
    if (m instanceof Response) return m;
    const q = page_query(new URL(request.url), "date");
    if (q instanceof Response) return q;

    const [page, owed] = await Promise.all([
      npo_settlements(m.npo_id, q),
      q.next ? undefined : npo_owed_history(m.npo_id),
    ]);
    const grants = await grants_with_deductions(m.npo_id, page.items);
    return no_store({
      grants: grants.map(grant_row),
      next_cursor: page.next ?? null,
      ...(owed && { owed_history: owed.map(owed_row) }),
    });
  }
);

export const action = partner_route(async () => problem("not_found"));

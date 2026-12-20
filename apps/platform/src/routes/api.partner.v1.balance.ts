import { href } from "react-router";
import { resp } from "@/helpers/https";
import { absolute, usd_minor } from "$/connector/money";
import { open_key, partner_route } from "$/partner/gate";
import { problem } from "$/partner/problem";
import { payout_cents } from "$/payouts/amount";
import {
  next_payout_at,
  npo_balances,
  payout_blocked,
} from "$/payouts/balances";
import { owed_netting_on } from "$/payouts/owed-run";
import { npo_payout_plan } from "$/payouts/payout-plan";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.balance";

export const loader = partner_route(
  async ({ request, context }: Route.LoaderArgs) => {
    const live = await open_key(db, request, "read", context);
    if (live instanceof Response) return live;
    const id = live.npo_id;
    const b = await npo_balances(id);
    // no row only if the npo was deleted after the key check: no balance, no payout to block
    const nets = await owed_netting_on();
    const plan = b.npo
      ? await npo_payout_plan(db, id, b.payout_min, nets)
      : null;
    const blocked = b.npo ? await payout_blocked(b.npo, plan, nets) : null;
    // the grant balance is the dashboard's figure in the run's own cents. what
    // the run pays of it is the run's plan: gross before what is owed comes off,
    // and nothing unless the net reaches the minimum
    const gross = payout_cents([b.bal_cash]);
    const pays = plan?.status === "pay";
    // what the run pays is the plan's pending rows; cash the plan doesn't pay
    // (a returned transfer's credit, rows mid-claim) stays pending
    const available = pays ? Math.min(usd_minor(plan.gross), gross) : 0;
    const body = {
      currency: "USD",
      as_of: new Date().toISOString(),
      available_minor: available,
      pending_minor: Math.max(gross - available, 0),
      savings_minor: usd_minor(b.bal_liq),
      investments_minor: usd_minor(b.bal_lock),
      next_payout:
        plan?.status === "pay" && !blocked
          ? {
              date: next_payout_at().toISOString(),
              amount_minor: usd_minor(plan.net),
            }
          : null,
      payout_blocked: blocked,
      payout_minimum_minor: usd_minor(b.payout_min),
      // Better Giving is a grantmaker to a 501(c)(3) and the fiscal sponsor
      // of a group it sponsors: the site words its memo lines by it
      relationship: b.npo?.fiscal_sponsored ? "fiscally_sponsored" : "grantee",
      manage_url: absolute(
        href("/admin/:id/dashboard/payouts", { id: `${id}` })
      ),
    };
    return resp.json(body, 200, { "cache-control": "no-store" });
  }
);

export const action = partner_route(async () => problem("not_found"));

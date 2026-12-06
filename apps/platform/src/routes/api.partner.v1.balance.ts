import { href } from "react-router";
import { resp } from "@/helpers/https";
import { absolute, usd_minor } from "$/connector/money";
import { open_key, partner_route } from "$/partner/gate";
import { problem } from "$/partner/problem";
import {
  next_payout_at,
  npo_balances,
  payout_blocked,
} from "$/payouts/balances";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.balance";

export const loader = partner_route(async ({ request }: Route.LoaderArgs) => {
  const live = await open_key(db, request, "read");
  if (live instanceof Response) return live;
  const id = live.npo_id;
  const b = await npo_balances(id);
  // no row only if the npo was deleted after the key check: no balance, no payout to block
  const blocked = b.npo ? await payout_blocked(b.npo) : null;
  // the dashboard's own rule: the grant balance pays out once it reaches the
  // nonprofit's minimum; below it the money is pending, not due
  const due = b.bal_cash >= b.payout_min;
  const body = {
    currency: "USD",
    as_of: new Date().toISOString(),
    available_minor: due ? usd_minor(b.bal_cash) : 0,
    pending_minor: due ? 0 : usd_minor(b.bal_cash),
    savings_minor: usd_minor(b.bal_liq),
    investments_minor: usd_minor(b.bal_lock),
    next_payout:
      due && !blocked
        ? {
            date: next_payout_at().toISOString(),
            amount_minor: usd_minor(b.bal_cash),
          }
        : null,
    payout_blocked: blocked,
    payout_minimum_minor: usd_minor(b.payout_min),
    manage_url: absolute(href("/admin/:id/dashboard/payouts", { id: `${id}` })),
  };
  return resp.json(body, 200, { "cache-control": "no-store" });
});

export const action = partner_route(async () => problem("not_found"));

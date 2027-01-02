import { CronExpressionParser } from "cron-parser";
import { GRANTS_CRON, GRANTS_EXEC_DELAY_DAYS } from "@/constants/grants";
import { min_payout_amount } from "@/npo/schema";
import { npo_default_bapp } from "../pg/queries/banking";
import { nav_ltd } from "../pg/queries/nav";
import { type INpo, npo_get } from "../pg/queries/npo";
import type { NetPlan } from "./net-owed";
import { npo_return_hold } from "./resend-returned";

/** when the grants run next pays out. a trigger whose execution hasn't happened
 * yet is the next payout, else the next trigger's. the dashboard and the
 * partner balance both read it here, so the two never differ */
export function next_payout_at(now = new Date()): Date {
  const interval = CronExpressionParser.parse(GRANTS_CRON, {
    currentDate: now,
    tz: "UTC",
  });
  const ms_delay = GRANTS_EXEC_DELAY_DAYS * 24 * 60 * 60 * 1000;
  const exec_from_prev = new Date(
    interval.prev().toDate().getTime() + ms_delay
  );
  return exec_from_prev > now
    ? exec_from_prev
    : new Date(interval.next().toDate().getTime() + ms_delay);
}

/** a nonprofit's money as the dashboard shows it, in dollars: savings, what
 * its investment units are worth, the grant balance waiting for payout, and
 * the minimum that balance must reach to pay out */
export async function npo_balances(id: number) {
  const [ltd, npo] = await Promise.all([nav_ltd(), npo_get(id)]);
  return {
    bal_liq: npo?.liq ?? 0,
    bal_lock: (npo?.lock_units ?? 0) * ltd.price,
    bal_cash: npo?.cash ?? 0,
    payout_min: npo?.payout_minimum ?? min_payout_amount,
    ltd,
    npo,
  };
}

export type PayoutBlocked = "inactive" | "no_payout_method" | "on_hold";

/** why the grants run would not send this nonprofit's payout, by the checks
 * `grant_eligibility` (api.cron.grants/eligibility.ts) makes in the same order:
 * an inactive nonprofit is skipped first, a returned transfer holds it, and
 * with no default bank there is nowhere to send. a run that nets what the
 * nonprofit owes needs a bank only when `plan` pays out: under the minimum or
 * taken whole by what is owed, it sends no transfer. one paid by a wire sent
 * by hand is blocked only when inactive: the run sends it nothing, and staff
 * send the wire on no schedule. takes the row `npo_balances` already read */
export async function payout_blocked(
  npo: INpo,
  plan: NetPlan | null,
  nets: boolean
): Promise<PayoutBlocked | null> {
  if (npo.active === false) return "inactive";
  if (npo.payout_method === "manual_wire") return null;
  if (await npo_return_hold(npo.id)) return "on_hold";
  if (nets && plan?.status !== "pay") return null;
  if (!(await npo_default_bapp(npo.id))) return "no_payout_method";
  return null;
}

import { CronExpressionParser } from "cron-parser";
import { GRANTS_CRON, GRANTS_EXEC_DELAY_DAYS } from "@/constants/grants";
import { min_payout_amount } from "@/npo/schema";
import { npo_default_bapp } from "../pg/queries/banking";
import { npos_manual_wire } from "../pg/queries/manual-wire";
import { nav_ltd } from "../pg/queries/nav";
import { npo_get } from "../pg/queries/npo";
import { npo_return_hold } from "./resend-returned";

/** when the grants run next pays out. a trigger whose execution hasn't happened
 * yet is the next payout, else the next trigger's. the dashboard and the
 * partner balance both read it here, so the two never differ */
export function next_payout_at(now = new Date()): Date {
  const interval = CronExpressionParser.parse(GRANTS_CRON, {
    currentDate: now,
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
 * with no default bank there is nowhere to send. one paid by a wire sent by
 * hand is not blocked here: the run marks its payout pending on the date and
 * staff send the wire */
export async function payout_blocked(
  id: number
): Promise<PayoutBlocked | null> {
  if ((await npo_get(id))?.active === false) return "inactive";
  if ((await npos_manual_wire([id])).has(id)) return null;
  if (await npo_return_hold(id)) return "on_hold";
  if (!(await npo_default_bapp(id))) return "no_payout_method";
  return null;
}

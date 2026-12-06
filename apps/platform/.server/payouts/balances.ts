import { CronExpressionParser } from "cron-parser";
import { GRANTS_CRON, GRANTS_EXEC_DELAY_DAYS } from "@/constants/grants";
import { min_payout_amount } from "@/npo/schema";
import { nav_ltd } from "../pg/queries/nav";
import { npo_get } from "../pg/queries/npo";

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

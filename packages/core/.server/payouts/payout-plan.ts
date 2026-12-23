import type { DbOrTx } from "../pg/queries/helpers";
import { outstanding_for_npo_read } from "../pg/queries/owed";
import { npo_pending_amounts } from "../pg/queries/payout";
import { type IOwedOutstanding, type NetPlan, net_owed } from "./net-owed";
import { payout_total } from "./transfer";

/**
 * what a grants run does for an npo whose pending payouts are `amounts`: the
 * cents it sends (`payout_total`, half down) taken against what the npo owes
 * and judged on the payout minimum. `settle_npo_payouts` claims on this plan
 * and the partner balance reads it, so what a site is shown is what the run
 * does
 */
export function payout_plan(
  amounts: number[],
  owed: IOwedOutstanding[],
  minimum: number
): NetPlan {
  return net_owed(payout_total(amounts), owed, minimum);
}

/** `payout_plan` for an npo's pending payouts as they stand, read without
 * locking or writing; null when none are pending. `nets` is the run's own
 * `owed_netting_on()` switch */
export async function npo_payout_plan(
  pg: DbOrTx,
  npo_id: number,
  minimum: number,
  nets: boolean
): Promise<NetPlan | null> {
  const amounts = await npo_pending_amounts(pg, npo_id);
  if (amounts.length === 0) return null;
  const owed = nets ? await outstanding_for_npo_read(pg, npo_id) : [];
  return payout_plan(amounts, owed, minimum);
}

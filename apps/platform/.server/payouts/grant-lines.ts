import {
  grant_run_deductions,
  type IGrantRunDeductions,
} from "../pg/queries/owed-history";
import type { GrantRow } from "../pg/queries/payout";

/** a grant, with its run's gross, deductions and net when it recovered or
 * paid back anything owed */
export interface GrantLine extends GrantRow {
  run?: IGrantRunDeductions;
}

export function grants_with_deductions(
  npo_id: number,
  grants: GrantRow[]
): Promise<GrantLine[]> {
  return Promise.all(
    grants.map(async (g) => {
      const run = await grant_run_deductions(npo_id, g.id);
      return run && run.deductions.length > 0 ? { ...g, run } : g;
    })
  );
}

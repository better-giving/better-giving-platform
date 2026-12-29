import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { report_error } from "@/errors/report";
import type { IMsg } from "@/queue/types";
import { TERMS_RECOVERY_FROM, terms_effective_at } from "@/terms";
import { owed_deductions, stage } from "../env";
import { aws_monitor } from "../kit/slack";
import { guarded } from "../partner/events";
import { emit_payment_updated } from "../partner/payment-events";
import type { DbOrTx } from "../pg/queries/helpers";
import {
  type IOwedRecovery,
  type OwedParty,
  recover_owed,
  repay_owed,
} from "../pg/queries/owed";
import { dists } from "../pg/schema/dist";
import { partner_payments, partner_tenants } from "../pg/schema/partner";
import type { IRecovery, NetPlan } from "./net-owed";

let misconfig_reported = false;

/** whether the grant and commission runs net what parties owe: the
 * `OWED_DEDUCTIONS` switch is on and the recovery start date parses. on
 * with no date, they net nothing and say so once per server instance; the
 * rows' own rule (`owed_deductible`) holds back the rest until that date */
export async function owed_netting_on(): Promise<boolean> {
  if (!owed_deductions) return false;
  if (terms_effective_at(TERMS_RECOVERY_FROM)) return true;
  if (!misconfig_reported) {
    misconfig_reported = true;
    await aws_monitor
      .send_alert({
        type: "ERROR",
        from: `owed-netting:${stage}`,
        title: "owed deductions on with no terms effective date",
        body: `OWED_DEDUCTIONS is on but TERMS_RECOVERY_FROM (@/terms.ts) is not a date: ${JSON.stringify(TERMS_RECOVERY_FROM)}. the grant and commission runs net nothing until it is.`,
      })
      .catch((err) =>
        report_error(err, { alert: "owed netting misconfigured" })
      );
  }
  return false;
}

/** one netting run per party at a time: a claim and an unfunded release take
 * this before any payout, commission or owed row, so the two queue instead of
 * each holding a row the other waits on. a refund takes no such lock; the
 * claim matches its row order instead */
export async function lock_run(tx: DbOrTx, key: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`
  );
}

/** each recovery and due-back payment in `plan`, as entries under the run's
 * `ref`. returns the donation ids whose nonprofit gift debt (`received_usd > 0`,
 * excluding fee-only rows) reached settled (`< $0.01` outstanding) through this
 * run's recovery */
export async function deduct(
  tx: DbOrTx,
  party: OwedParty,
  reason: IOwedRecovery["reason"],
  plan: Exclude<NetPlan, { status: "under_minimum" }>,
  ref: string
): Promise<string[]> {
  const now = new Date().toISOString();
  const entry = (r: IRecovery) => ({
    donation_id: r.donation_id,
    party,
    usd: r.usd,
    reason,
    ref,
    now,
  });
  const repaid: string[] = [];
  for (const r of plan.recovered) {
    const row = await recover_owed(tx, entry(r));
    if (
      "npo_id" in party &&
      row &&
      row.entry_usd > 0 &&
      row.received_usd > 0 &&
      (row.outstanding_usd ?? 0) < 0.01
    ) {
      repaid.push(r.donation_id);
    }
  }
  for (const r of plan.repaid) await repay_owed(tx, entry(r));
  return repaid;
}

/** writes `payment.updated` for each donation in `donation_ids` whose
 * Stripe-routed share reads `repaid`. runs inside a savepoint (`guarded`) so
 * a partner-event failure never aborts the surrounding payout transaction, and
 * pre-filters to routed partner shares for `npo_id` in one query so non-partner
 * and pooled recoveries take no per-row lookups. emit last in the committing
 * transaction so the tenant event lock is held only to commit */
export async function emit_repaid(
  tx: DbOrTx,
  npo_id: number,
  donation_ids: string[]
): Promise<IMsg[]> {
  if (donation_ids.length === 0) return [];
  return guarded(tx, async (sp) => {
    const targets = await sp
      .select({ donation_id: dists.donation_id })
      .from(dists)
      .innerJoin(
        partner_payments,
        and(
          eq(partner_payments.donation_id, dists.donation_id),
          eq(partner_payments.npo_id, dists.to_id)
        )
      )
      .innerJoin(
        partner_tenants,
        eq(partner_tenants.npo_id, partner_payments.npo_id)
      )
      .where(
        and(
          eq(dists.to_id, npo_id),
          inArray(dists.donation_id, donation_ids),
          isNotNull(dists.stripe_routed_to),
          isNotNull(dists.stripe_transfer_id)
        )
      );
    const msgs: IMsg[] = [];
    for (const { donation_id } of targets) {
      msgs.push(
        ...(await emit_payment_updated(sp, {
          donation_id,
          npo_id,
          change: "repaid",
        }))
      );
    }
    return msgs;
  });
}

/** the step that has to go with resetting a netted claim's rows to pending by
 * hand, in the same transaction, or the next run pays the party in full while
 * the ledger counts what it owes as recovered */
export function undo_deductions(party: OwedParty, ref: string) {
  const [[key, id]] = Object.entries(party) as [[string, string | number]];
  return `run unrecover_owed({ ${key}: ${JSON.stringify(id)}, ref: "${ref}" }) in the transaction that resets them, never the reset alone (it takes back the recover and repay entries under ref ${ref} on the party's owed rows; a claim that netted nothing has none)`;
}

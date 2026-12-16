// the handler of every queue kind, shared by both ways in: the cloudflare
// consumer (workers/queue.ts) and the qstash route (route.ts), which still
// takes messages sent before the producer moved. one set of functions, so a
// delivery means the same work whichever carried it.
import type { Handlers, IAttempt, Kind } from "@/queue";
import { NPO_DIST } from "@/queue/envelope";
import { deliver_event } from "$/partner/deliver";
import { db } from "$/pg/db";
import { transfer_routed_dist } from "$/stripe-connect/transfer";
import { handle_npo } from "../api.q-don-dist.$npo_id/npo";
import { handle_lock_tx_created } from "./handle-bal-tx";
import {
  handle_banking_approved,
  handle_banking_deleted,
  handle_banking_new_account,
  handle_banking_rejected,
  handle_banking_set_default,
} from "./handle-banking";
import { handle_don_dist } from "./handle-don-dist";
import { handle_don_match } from "./handle-don-match";
import { handle_don_match_chase } from "./handle-don-match-chase";
import {
  handle_don_fund_receipt,
  handle_don_receipt,
} from "./handle-don-receipt";
import { handle_don_sttl_dist } from "./handle-don-sttl-dist";
import { handle_fiat_notice } from "./handle-fiat-notice";
import { handle_fund_member_removed } from "./handle-fund";
import { handle_hosted_site_provision } from "./handle-hosted-site-provision";
import { handle_invite } from "./handle-invite";
import { handle_owed_notice } from "./handle-owed-notice";
import { handle_paypal_order_capture } from "./handle-paypal-order";
import { handle_reg_created, handle_reg_updated } from "./handle-reg";
import { handle_tip_received } from "./handle-rev-log";
import {
  handle_sub_cancel_failed_email,
  handle_sub_deactivated,
} from "./handle-subscription";

export { recover_npo } from "../api.q-don-dist.$npo_id/npo";

export const handlers: Handlers = {
  "banking-approved": handle_banking_approved,
  "banking-default": handle_banking_set_default,
  "banking-deleted": handle_banking_deleted,
  "banking-new": handle_banking_new_account,
  "banking-rejected": handle_banking_rejected,
  "connect-transfer": transfer_routed_dist,
  "don-dist": (p) => handle_don_dist(db, p),
  "don-fund-receipt": handle_don_fund_receipt,
  "don-match": handle_don_match,
  "don-match-chase": handle_don_match_chase,
  "don-sttl-dist": handle_don_sttl_dist,
  "don-sttl-receipt": handle_don_receipt,
  "fiat-notice": handle_fiat_notice,
  "fund-member-removed": handle_fund_member_removed,
  "hosted-site-provision": (p, a) => handle_hosted_site_provision(db, p, a),
  "invite-email": handle_invite,
  "lock-tx-created": handle_lock_tx_created,
  "owed-notice": (p) => handle_owed_notice(db, p),
  "partner-event": (p) => deliver_event(db, p.id),
  "paypal-order-capture": handle_paypal_order_capture,
  "reg-created": handle_reg_created,
  "reg-updated": handle_reg_updated,
  "sub-cancel-failed-email": handle_sub_cancel_failed_email,
  "sub-deactivated": handle_sub_deactivated,
  "tip-received": handle_tip_received,
};

/** whether `event` names a handler; the route's 400 for one that does not */
export const is_kind = (event: string): event is Kind =>
  Object.hasOwn(handlers, event);

/**
 * runs the handler for `event`. the payload's shape is the producer's promise,
 * not checked here: the `Handlers` literal guarantees it per kind, but the
 * dynamic lookup erases the relation for tsc.
 */
export async function run_handler(
  event: Kind | typeof NPO_DIST,
  payload: unknown,
  attempt: IAttempt
): Promise<void> {
  if (event === NPO_DIST) {
    await handle_npo(payload as Parameters<typeof handle_npo>[0]);
    return;
  }
  await (handlers[event] as (p: unknown, a: IAttempt) => Promise<unknown>)(
    payload,
    attempt
  );
}

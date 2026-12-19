import { withdraw_core } from "#/pages/admin/shared/withdraw-form/withdraw-action";
import { balance_tx_row, payout_row } from "$/partner/dashboard/rows";
import {
  balances_row,
  dollars_str,
  MoveBody,
  read_body,
  request_hash_of,
  require_idem_key,
  SOURCE_OF,
  with_dashboard_idempotency,
} from "$/partner/dashboard/writes";
import { partner_route } from "$/partner/gate";
import { open_member } from "$/partner/member-gate";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.dashboard_.withdrawals";

export const loader = partner_route(async () => problem("not_found"));

/** a withdrawal from savings or investments, by the dashboard withdrawal's
 * own rules. one logical write per `Idempotency-Key` */
export const action = partner_route(
  async ({ request, context }: Route.ActionArgs) => {
    if (request.method !== "POST") return problem("not_found");
    const m = await open_member(db, request, "list_write", context);
    if (m instanceof Response) return m;
    const idem = require_idem_key(request);
    if (idem instanceof Response) return idem;

    const body = await read_body(request, MoveBody);
    if (body instanceof Response) return body;

    const hash = request_hash_of("withdrawals", {
      from: body.from,
      amount_minor: body.amount_minor,
    });
    return with_dashboard_idempotency(db, m.npo_id, idem, hash, async (tx) => {
      const res = await withdraw_core(
        m.npo_id,
        {
          amount: dollars_str(body.amount_minor),
          source: SOURCE_OF[body.from],
        },
        tx
      );
      if ("refusal" in res) {
        return problem("unprocessable", { detail: res.refusal });
      }
      return {
        status: 201,
        body: {
          withdrawal: balance_tx_row(res.tx),
          ...(res.payout && { payout: payout_row(res.payout) }),
          balances: balances_row(res.bals),
        },
      };
    });
  }
);

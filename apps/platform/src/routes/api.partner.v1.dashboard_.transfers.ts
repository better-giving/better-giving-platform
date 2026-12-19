import { transfer_core } from "#/pages/admin/shared/transfer-form/transfer-action";
import { balance_tx_row } from "$/partner/dashboard/rows";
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
import type { Route } from "./+types/api.partner.v1.dashboard_.transfers";

export const loader = partner_route(async () => problem("not_found"));

/** a move between savings and investments, by the dashboard transfer's own
 * rules. one logical write per `Idempotency-Key` */
export const action = partner_route(
  async ({ request, context }: Route.ActionArgs) => {
    if (request.method !== "POST") return problem("not_found");
    const m = await open_member(db, request, "list_write", context);
    if (m instanceof Response) return m;
    const idem = require_idem_key(request);
    if (idem instanceof Response) return idem;

    const body = await read_body(request, MoveBody);
    if (body instanceof Response) return body;

    const hash = request_hash_of("transfers", {
      from: body.from,
      amount_minor: body.amount_minor,
    });
    return with_dashboard_idempotency(db, m.npo_id, idem, hash, async (tx) => {
      const res = await transfer_core(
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
          transfer: balance_tx_row(res.tx),
          balances: balances_row(res.bals),
        },
      };
    });
  }
);

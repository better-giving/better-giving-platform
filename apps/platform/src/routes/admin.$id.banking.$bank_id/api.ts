import * as v from "valibot";
import { admin_ctx } from "#/.server/auth";
import { dataWithError, dataWithSuccess } from "#/.server/toast";
import { report_degraded_null } from "#/errors/report";
import { METHOD_NOT_FOUND } from "#/pages/admin/banking/messages";
import { set_default_core } from "#/pages/admin/banking/set-default";
import { resp } from "@/helpers/https";
import { $int_gte1 } from "@/schemas";
import { wise } from "$/kit/wise";
import { bapp_get } from "$/pg/queries/banking";
import type { Route } from "./+types/route";

export const loader = async (args: Route.LoaderArgs) => {
  const p = v.safeParse($int_gte1, args.params.bank_id);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const bank_id = p.output;
  const npo_id = args.context.get(admin_ctx);

  const x = await bapp_get(bank_id.toString());
  if (!x || x.npo_id !== npo_id) throw resp.status(404);

  // a wise outage must not take the payout method down with it: its status, the
  // uploaded bank statement, Delete and Set Default are all ours. neither action
  // reads the account, so both stay live — the page just can't show the numbers.
  const y = await wise.v2_account(bank_id).catch(report_degraded_null);
  return { ...(y ?? {}), id: bank_id, ba: x, wacc_unavailable: !y };
};

export const default_action = async (args: Route.ActionArgs) => {
  const p_id = v.safeParse($int_gte1, args.params.bank_id);
  if (p_id.issues) throw resp.status(400, p_id.issues[0].message);
  const bank_id = p_id.output;
  const npo_id = args.context.get(admin_ctx);

  const done = await set_default_core(npo_id, bank_id);
  if ("not_found" in done) return dataWithError(null, METHOD_NOT_FOUND);
  if ("refusal" in done) return dataWithError(null, done.refusal);
  return dataWithSuccess(null, "Payout method set as default");
};

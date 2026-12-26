import * as v from "valibot";
import { report_degraded_null, report_error } from "@/errors/report";
import { msg } from "@/queue";
import { $int_gte1 } from "@/schemas";
import { DEFAULT_DELETE_REFUSED } from "$/banking/messages";
import { enqueue } from "$/kit/queue";
import { wise } from "$/kit/wise";
import { account_row, method_row } from "$/partner/dashboard/rows";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { bapp_delete_guarded, bapp_get } from "$/pg/queries/banking";
import { no_store } from "../partner/dashboard/page";
import { type IPartnerArgs, partner_route } from "../partner/gate";
import { open_member } from "../partner/member-gate";

/** one bank account as its page shows it: the filing, and the account's
 * details from Wise. a Wise outage leaves the filing up and the details out */
export const loader = partner_route(
  async ({ request, context, params }: IPartnerArgs<"bank_id">) => {
    const m = await open_member(db, request, "read", context);
    if (m instanceof Response) return m;

    const p = v.safeParse($int_gte1, params.bank_id);
    // not a bank id: no such bank, as for another nonprofit's
    if (p.issues) return problem("not_found");
    const bank_id = p.output;
    const bapp = await bapp_get(String(bank_id));
    if (!bapp || bapp.npo_id !== m.npo_id) return problem("not_found");

    const account = await wise.v2_account(bank_id).catch(report_degraded_null);
    return no_store({
      ...method_row(bapp),
      account: account ? account_row(account) : null,
      account_unavailable: !account,
    });
  }
);

/** removes a bank account by the page's rule: the default goes only when no
 * approved one could take its place */
export const action = partner_route(
  async ({ request, context, params }: IPartnerArgs<"bank_id">) => {
    if (request.method !== "DELETE") return problem("not_found");
    const m = await open_member(db, request, "list_write", context);
    if (m instanceof Response) return m;

    const p = v.safeParse($int_gte1, params.bank_id);
    if (p.issues) return problem("not_found");
    const bapp = await bapp_get(String(p.output));
    if (!bapp || bapp.npo_id !== m.npo_id) return problem("not_found");

    const result = await bapp_delete_guarded(bapp.id, bapp.npo_id);
    if (result === "refused") {
      return problem("unprocessable", { detail: DEFAULT_DELETE_REFUSED });
    }
    if (result === "not_found") return problem("not_found");
    // reported, not answered: the account is gone, and a retried DELETE is a 404
    try {
      await enqueue(
        msg("banking-deleted", {
          npo_id: bapp.npo_id,
          bank_id: bapp.id,
          bank_summary: bapp.bank_summary,
          changed_at: new Date().toISOString(),
        })
      );
    } catch (err) {
      report_error(err, { during: "banking deleted enqueue" });
    }
    return no_store({ deleted: true });
  }
);

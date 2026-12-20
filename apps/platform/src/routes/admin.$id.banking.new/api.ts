import type { ActionFunction } from "react-router";
import * as v from "valibot";
import { admin_ctx, user_ctx } from "#/.server/auth";
import { redirectWithSuccess } from "#/.server/toast";
import { file_bank_application } from "#/pages/admin/banking/file-application";
import { routes } from "#/pages/admin/routes";
import { new_bank as schema } from "@/banking/schema";
import { resp } from "@/helpers/https";
import { FOREIGN_DOC, may_store_doc } from "$/doc-access";
import { db } from "$/pg/db";

/** deploy-skew stub: old client bundles still hold `hasLoader: true` for this
 * route and request `.data` on client navigation; returning `{ step: null }`
 * skips the retired code step without triggering SingleFetchNoResultError */
export const loader = () => ({ step: null });

const is_form = (request: Request) => {
  const type = request.headers.get("content-type") ?? "";
  return (
    type.startsWith("application/x-www-form-urlencoded") ||
    type.startsWith("multipart/form-data")
  );
};

export const action: ActionFunction = async (args) => {
  // deploy-skew stub: an open old `<BankCodeStep />` tab submits a form post
  if (is_form(args.request)) return { state: "ok", sent: true, wait_s: 0 };
  const payload = await args.request.json();
  const p = v.safeParse(schema, payload);
  if (p.issues) return resp.fail(400, p.issues[0].message);
  const x = p.output;
  // `npo_admin_mdlwr` vouches for the url's npo only; the body's id is the client's say-so
  const npo_id = args.context.get(admin_ctx);
  if (x.endowmentID !== npo_id)
    return resp.fail(
      403,
      "A payout method can only be added to your own nonprofit"
    );
  // a new application holds nothing yet, so only the member's own upload goes
  const statement = x.bankStatementFile.publicUrl;
  if (!may_store_doc(args.context.get(user_ctx).id, statement, undefined)) {
    return resp.fail(400, FOREIGN_DOC);
  }

  const filed = await file_bank_application(db, npo_id, {
    wise_recipient_id: x.wiseRecipientID,
    bank_summary: x.bankSummary,
    bank_statement_url: statement,
  });
  if ("refusal" in filed) {
    return resp.fail(filed.refusal.status, filed.refusal.message);
  }

  return redirectWithSuccess(
    `../${routes.banking}`,
    "Banking application submitted"
  );
};

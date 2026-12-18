import type { ActionFunction } from "react-router";
import * as v from "valibot";
import { admin_ctx, user_ctx } from "#/.server/auth";
import { redirectWithSuccess } from "#/.server/toast";
import { routes } from "#/pages/admin/routes";
import { new_bank as schema } from "@/banking/schema";
import { resp } from "@/helpers/https";
import { msg } from "@/queue";
import { FOREIGN_DOC, may_store_doc } from "$/doc-access";
import { enqueue } from "$/kit/queue";
import { db } from "$/pg/db";
import { bapp_get, bapp_put, npo_bapp_count } from "$/pg/queries/banking";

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

  const count = await npo_bapp_count(npo_id);
  const row = {
    id: x.wiseRecipientID,
    npo_id,
    bank_summary: x.bankSummary,
    bank_statement_url: statement,
    rejection_reason: "",
    status: "under-review" as const,
    date_created: new Date().toISOString(),
  };
  const filed = count < 10 && (await bapp_put(db, row));
  let filed_account: Pick<typeof row, "date_created" | "bank_summary"> = row;
  if (!filed) {
    const existing = await bapp_get(x.wiseRecipientID);
    if (!existing) return resp.fail(400, "Max 10 payout methods allowed");
    if (existing.npo_id !== npo_id) {
      return resp.fail(
        409,
        "This bank account is already registered to another nonprofit"
      );
    }
    if (existing.status === "rejected") {
      return resp.fail(
        409,
        "This bank account was rejected. Contact support, or use different account details."
      );
    }
    if (existing.status !== "under-review") {
      return resp.fail(409, "This bank account is already on file");
    }
    // a retried submit: its first try may have filed the row but failed to enqueue
    filed_account = existing;
  }
  // the dedupe key names the account, so a retry's second notice is collapsed
  await enqueue(
    msg("banking-new", {
      npo_id,
      bank_id: row.id,
      bank_summary: filed_account.bank_summary,
      changed_at: filed_account.date_created,
    })
  );

  return redirectWithSuccess(
    `../${routes.banking}`,
    "Banking application submitted"
  );
};

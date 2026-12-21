import { report_error } from "#/errors/report";
import {
  filed_conflict,
  MAX_BANK_ACCOUNTS,
  MAX_BANK_ACCOUNTS_MSG,
} from "#/pages/admin/banking/file-application";
import { bank_summary } from "@/banking/summary";
import { msg } from "@/queue";
import { partner_doc_ref, read_doc } from "$/blob-upload";
import { enqueue } from "$/kit/queue";
import { ApplicationBody, sorted } from "$/partner/dashboard/banking-bodies";
import { application_row } from "$/partner/dashboard/rows";
import { wise_create_recipient } from "$/partner/dashboard/wise-relay";
import {
  read_body,
  request_hash_of,
  require_idem_key,
  with_dashboard_idempotency,
} from "$/partner/dashboard/writes";
import { partner_route } from "$/partner/gate";
import { open_member } from "$/partner/member-gate";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import {
  bank_request_put,
  lock_npo_bank_accounts,
  npo_open_bank_request_count,
} from "$/pg/queries/bank-change-requests";
import { bapp_get, npo_bapp_count } from "$/pg/queries/banking";
import type { Route } from "./+types/api.partner.v1.dashboard_.banking_.applications";

const NO_DOCUMENT =
  "No uploaded bank statement has this id. Upload it to /dashboard/banking/documents first.";
const ALREADY_ON_FILE = "This bank account is already on file";
const ALREADY_REQUESTED =
  "A request for this bank account is already waiting for confirmation.";

export const loader = partner_route(async () => problem("not_found"));

/**
 * asks for a new bank account: wise records it as a recipient now, and it
 * waits as a request until the member confirms it, so nothing is filed for
 * review and no money can move to it yet. the page's refusals apply: the cap
 * on accounts, counting the requests still open, and an account already filed.
 * one logical write per `Idempotency-Key`. the member gets the confirm link by
 * email once the request commits; a replay asks for it again, which the
 * sender holds off while a recent link is out
 */
export const action = partner_route(
  async ({ request, context }: Route.ActionArgs) => {
    if (request.method !== "POST") return problem("not_found");
    const m = await open_member(db, request, "list_write", context);
    if (m instanceof Response) return m;
    const idem = require_idem_key(request);
    if (idem instanceof Response) return idem;

    const body = await read_body(request, ApplicationBody);
    if (body instanceof Response) return body;

    const npo_id = m.npo_id;
    const hash = request_hash_of("banking_applications", {
      currency: body.currency,
      type: body.type,
      account_holder_name: body.account_holder_name,
      details: sorted(body.details),
      document_id: body.document_id,
      // the reply says whether the caller asked, so another member's retry
      // with the same key is a different request
      requested_by: m.member.email,
    });

    const res = await with_dashboard_idempotency(
      db,
      npo_id,
      idem,
      hash,
      async (tx) => {
        const ref = partner_doc_ref(npo_id, body.document_id);
        const doc = ref ? await read_doc(ref) : null;
        if (!ref || !doc) {
          return problem("unprocessable", {
            detail: NO_DOCUMENT,
            errors: [{ path: "document_id", message: "is not valid" }],
          });
        }
        // only its existence was wanted, not its bytes
        await doc.stream.cancel().catch(() => {});

        // read in the claim's transaction: a second connection waiting beside
        // it is a pool slot held for nothing. the claim locks only its own key,
        // so another key's application waits here until this one commits
        await lock_npo_bank_accounts(tx, npo_id);
        const filed = await npo_bapp_count(npo_id, tx);
        const open = await npo_open_bank_request_count(npo_id, tx);
        if (filed + open >= MAX_BANK_ACCOUNTS) {
          return problem("unprocessable", { detail: MAX_BANK_ACCOUNTS_MSG });
        }

        const created = await wise_create_recipient(body);
        if (!created.ok) return created.response;
        const recipient = created.data;
        const wise_recipient_id = String(recipient.id);

        // wise answers identical details with the recipient it already has, so
        // the account may be filed already, here or by another nonprofit. the
        // page takes its own under-review one as a retried submit; a request
        // can't, since it would ask to file what is already filed
        const existing = await bapp_get(wise_recipient_id, tx);
        if (existing) {
          const conflict = filed_conflict(existing, npo_id);
          return problem("unprocessable", {
            detail: conflict?.message ?? ALREADY_ON_FILE,
          });
        }

        const row = await bank_request_put(tx, {
          npo_id,
          wise_recipient_id,
          bank_summary: bank_summary(
            recipient.currency ?? body.currency,
            recipient.details?.accountNumber
          ),
          bank_statement_url: ref,
          requested_by: m.member.email,
        });
        if (!row) {
          return problem("unprocessable", { detail: ALREADY_REQUESTED });
        }
        return {
          status: 201,
          body: { application: application_row(row, m.member.email) },
        };
      }
    );
    if (res.status === 200 || res.status === 201) {
      await send_confirm_link(res);
    }
    return res;
  }
);

/** queues the confirm email for the request an answer names. a failure is
 * reported, not answered: the request stands, and a replay of the same key
 * queues it again */
async function send_confirm_link(res: Response) {
  try {
    const body = await res.clone().json();
    const id = body?.application?.id;
    if (typeof id !== "string") return;
    await enqueue(msg("bank-request-confirm", { id }));
  } catch (err) {
    report_error(err, { during: "bank request confirm enqueue" });
  }
}

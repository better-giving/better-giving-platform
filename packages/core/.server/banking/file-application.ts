import { type IBankingPayload, msg } from "@/queue";
import { enqueue } from "../kit/queue";
import { type Db, db as pool } from "../pg/db";
import {
  lock_npo_bank_accounts,
  npo_open_bank_request_count,
} from "../pg/queries/bank-change-requests";
import { bapp_get, bapp_put, npo_bapp_count } from "../pg/queries/banking";
import type { DbOrTx } from "../pg/queries/helpers";

/** a nonprofit files at most this many bank accounts */
export const MAX_BANK_ACCOUNTS = 10;
export const MAX_BANK_ACCOUNTS_MSG = `You can have up to ${MAX_BANK_ACCOUNTS} bank accounts.`;

export interface IBankFiling {
  wise_recipient_id: string;
  bank_summary: string;
  bank_statement_url: string;
}

export interface IFilingRefusal {
  status: 400 | 409;
  message: string;
}

/** `notice` is the team's "banking-new" notice, for the caller to send once
 * its transaction commits: a rolled-back filing must announce nothing */
export type FilingOutcome =
  | { ok: true; notice: IBankingPayload }
  | { refusal: IFilingRefusal };

const refused = (
  status: IFilingRefusal["status"],
  message: string
): IFilingRefusal => ({ status, message });

/** why a filing already made for this Wise recipient stops `npo_id` filing
 * it. none when it is the nonprofit's own still under review: a retried
 * submit, whose first try may have filed the row but failed to enqueue */
export function filed_conflict(
  existing: { npo_id: number; status: string },
  npo_id: number
): IFilingRefusal | undefined {
  if (existing.npo_id !== npo_id) {
    return refused(
      409,
      "This bank account is already registered to another nonprofit"
    );
  }
  if (existing.status === "rejected") {
    return refused(
      409,
      "This bank account was rejected. Contact support, or use different account details."
    );
  }
  if (existing.status !== "under-review") {
    return refused(409, "This bank account is already on file");
  }
  return undefined;
}

/**
 * files a bank account for review, by the rules the banking page files one
 * with: the cap, one filing per Wise recipient, and the team's notice.
 * the cap counts the nonprofit's open bank requests too, except one for this
 * same account, so confirming a request doesn't count it against itself. the
 * caller has already checked who asks and that the statement is theirs,
 * holds `lock_npo_bank_accounts` in `tx`, and sends `notice` after commit
 */
export async function file_bank_application(
  tx: DbOrTx,
  npo_id: number,
  x: IBankFiling
): Promise<FilingOutcome> {
  const filed_count = await npo_bapp_count(npo_id, tx);
  const open_count = await npo_open_bank_request_count(
    npo_id,
    tx,
    x.wise_recipient_id
  );
  const row = {
    id: x.wise_recipient_id,
    npo_id,
    bank_summary: x.bank_summary,
    bank_statement_url: x.bank_statement_url,
    rejection_reason: "",
    status: "under-review" as const,
    date_created: new Date().toISOString(),
  };
  const filed =
    filed_count + open_count < MAX_BANK_ACCOUNTS && (await bapp_put(tx, row));
  let filed_account: Pick<typeof row, "date_created" | "bank_summary"> = row;
  if (!filed) {
    const existing = await bapp_get(x.wise_recipient_id, tx);
    if (!existing) {
      return { refusal: refused(400, MAX_BANK_ACCOUNTS_MSG) };
    }
    const conflict = filed_conflict(existing, npo_id);
    if (conflict) return { refusal: conflict };
    filed_account = existing;
  }
  return {
    ok: true,
    notice: {
      npo_id,
      bank_id: row.id,
      bank_summary: filed_account.bank_summary,
      changed_at: filed_account.date_created,
      under_review: true,
    },
  };
}

/** the team's notice of a committed filing. the dedupe key names the account
 * and its stored `date_created`, so a retry's second notice is collapsed */
export async function send_filing_notice(notice: IBankingPayload) {
  await enqueue(msg("banking-new", notice));
}

/** files from the banking page: under the nonprofit's account lock, so it
 * and a bank request being confirmed can't both pass the cap */
export async function file_from_page(
  npo_id: number,
  x: IBankFiling,
  db: Db = pool
): Promise<FilingOutcome> {
  const filed = await db.transaction(async (tx) => {
    await lock_npo_bank_accounts(tx, npo_id);
    return file_bank_application(tx, npo_id, x);
  });
  if ("ok" in filed) await send_filing_notice(filed.notice);
  return filed;
}

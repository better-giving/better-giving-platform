import { msg } from "@/queue";
import { enqueue } from "../kit/queue";
import { bapp_get, bapp_put, npo_bapp_count } from "../pg/queries/banking";
import type { DbOrTx } from "../pg/queries/helpers";

/** a nonprofit files at most this many bank accounts */
export const MAX_BANK_ACCOUNTS = 10;
export const MAX_BANK_ACCOUNTS_MSG = `Max ${MAX_BANK_ACCOUNTS} payout methods allowed`;

export interface IBankFiling {
  wise_recipient_id: string;
  bank_summary: string;
  bank_statement_url: string;
}

export interface IFilingRefusal {
  status: 400 | 409;
  message: string;
}

export type FilingOutcome = { ok: true } | { refusal: IFilingRefusal };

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
 * with: the cap, one filing per Wise recipient, and the reviewers' notice.
 * the caller has already checked who asks and that the statement is theirs
 */
export async function file_bank_application(
  db: DbOrTx,
  npo_id: number,
  x: IBankFiling
): Promise<FilingOutcome> {
  const count = await npo_bapp_count(npo_id, db);
  const row = {
    id: x.wise_recipient_id,
    npo_id,
    bank_summary: x.bank_summary,
    bank_statement_url: x.bank_statement_url,
    rejection_reason: "",
    status: "under-review" as const,
    date_created: new Date().toISOString(),
  };
  const filed = count < MAX_BANK_ACCOUNTS && (await bapp_put(db, row));
  let filed_account: Pick<typeof row, "date_created" | "bank_summary"> = row;
  if (!filed) {
    const existing = await bapp_get(x.wise_recipient_id, db);
    if (!existing) {
      return { refusal: refused(400, MAX_BANK_ACCOUNTS_MSG) };
    }
    const conflict = filed_conflict(existing, npo_id);
    if (conflict) return { refusal: conflict };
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
  return { ok: true };
}

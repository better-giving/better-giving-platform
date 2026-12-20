import { eq } from "drizzle-orm";
import { report_error } from "#/errors/report";
import {
  file_bank_application,
  send_filing_notice,
} from "#/pages/admin/banking/file-application";
import type { Db } from "../pg/db";
import {
  bank_request_confirm,
  lock_npo_bank_accounts,
} from "../pg/queries/bank-change-requests";
import { bank_request_by_token } from "../pg/queries/bank-request-tokens";
import type { DbOrTx } from "../pg/queries/helpers";
import { npos } from "../pg/schema/npo";

/** what `/bank-confirm?token=<token>` shows. `gone` is one shape for an
 * unknown, malformed or lapsed link, so the page tells a guesser nothing. a
 * confirmed request keeps showing as `confirmed`. `refused` is a filing rule
 * that stops it now (the cap, or the account filed elsewhere): the request
 * stays open until it lapses, so it can be confirmed once the rule allows */
export type ConfirmPage =
  | { state: "gone" }
  | { state: "ready"; npo_name: string; account: string }
  | { state: "confirmed"; npo_name: string; account: string }
  | { state: "refused"; npo_name: string; account: string; message: string };

export type ConfirmResult = { page: ConfirmPage; status: number };

const GONE: ConfirmResult = { page: { state: "gone" }, status: 404 };

const lapsed = (expires_at: string, now: Date) =>
  Date.parse(expires_at) <= now.getTime();

async function npo_name(db: DbOrTx, npo_id: number) {
  const [npo] = await db
    .select({ name: npos.name })
    .from(npos)
    .where(eq(npos.id, npo_id));
  return npo?.name ?? "your organization";
}

export async function read_confirm_page(
  db: DbOrTx,
  token: string,
  now = new Date()
): Promise<ConfirmResult> {
  const req = await bank_request_by_token(db, token);
  if (!req) return GONE;
  const shown = {
    npo_name: await npo_name(db, req.npo_id),
    account: req.bank_summary,
  };
  if (req.confirmed_at) {
    return { page: { state: "confirmed", ...shown }, status: 200 };
  }
  if (lapsed(req.expires_at, now)) return GONE;
  return { page: { state: "ready", ...shown }, status: 200 };
}

/**
 * files the request a link names into staff review, by the banking page's
 * rules, and marks it confirmed. under the nonprofit's account lock, so the
 * cap holds against a banking-page filing and a Partner API request at
 * once. the team's notice goes after commit. confirming twice shows
 * `confirmed` and files nothing more
 */
export async function confirm_bank_request(
  db: Db,
  token: string,
  now = new Date()
): Promise<ConfirmResult> {
  const peek = await bank_request_by_token(db, token);
  if (!peek) return GONE;

  const out = await db.transaction(async (tx) => {
    await lock_npo_bank_accounts(tx, peek.npo_id);
    const req = await bank_request_by_token(tx, token, true);
    if (!req) return null;
    const shown = {
      npo_name: await npo_name(tx, req.npo_id),
      account: req.bank_summary,
    };
    if (req.confirmed_at) {
      return { page: { state: "confirmed", ...shown } as const, status: 200 };
    }
    if (lapsed(req.expires_at, now)) return null;
    const filed = await file_bank_application(tx, req.npo_id, {
      wise_recipient_id: req.wise_recipient_id,
      bank_summary: req.bank_summary,
      bank_statement_url: req.bank_statement_url,
    });
    if ("refusal" in filed) {
      return {
        page: {
          state: "refused",
          ...shown,
          message: filed.refusal.message,
        } as const,
        status: 409,
      };
    }
    await bank_request_confirm(tx, req.id, now);
    return {
      page: { state: "confirmed", ...shown } as const,
      status: 200,
      notice: filed.notice,
    };
  });
  if (!out) return GONE;

  if (out.notice) {
    // the filing stands either way; staff see it in their list without it
    await send_filing_notice(out.notice).catch((err) =>
      report_error(err, { npo_id: peek.npo_id, during: "bank confirm notice" })
    );
  }
  return { page: out.page, status: out.status };
}

import { eq } from "drizzle-orm";
import { bank_request_confirm } from "emails";
import type { IBankRequestConfirmPayload } from "@/queue";
import { send_email_or_throw } from "$/email";
import { base_url } from "$/env";
import { db } from "$/pg/db";
import {
  issue_bank_request_token,
  withdraw_bank_request_token,
} from "$/pg/queries/bank-change-requests";
import { npos } from "$/pg/schema/npo";

const HOUR_MS = 60 * 60 * 1000;

/** the time the request has left, to the nearest hour and never under one: a
 * resend late in its life must not promise the full 72 */
export function time_left(expires_at: string, now: Date) {
  const h = Math.max(
    1,
    Math.round((Date.parse(expires_at) - now.getTime()) / HOUR_MS)
  );
  return h === 1 ? "1 hour" : `${h} hours`;
}

/**
 * mails the member who asked for a bank account the link that confirms it.
 * the token is minted here, so it never rides the queue; nothing goes for a
 * request already confirmed, lapsed, or mailed in the last ten minutes. a
 * send that fails takes its token back, so the retry mails again
 */
export async function handle_bank_request_confirm(
  p: IBankRequestConfirmPayload
) {
  const now = new Date();
  const issued = await issue_bank_request_token(db, p.id, now);
  if (!issued) return;
  const { token, row } = issued;
  try {
    const [npo] = await db
      .select({ name: npos.name })
      .from(npos)
      .where(eq(npos.id, row.npo_id));
    const { node, subject } = bank_request_confirm.template({
      url: `${base_url}/bank-confirm?token=${token}`,
      account: row.bank_summary,
      npo_name: npo?.name ?? "your organization",
      expires_in: time_left(row.expires_at, now),
    });
    await send_email_or_throw({ node, subject, to: [row.requested_by] });
  } catch (err) {
    await withdraw_bank_request_token(db, row.id, token);
    throw err;
  }
}

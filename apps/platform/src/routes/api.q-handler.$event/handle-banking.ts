import { eq } from "drizzle-orm";
import { banking } from "emails";
import { report_error } from "@/errors/report";
import type { IBankingPayload } from "@/queue";
import { send_email_or_throw } from "$/email";
import { base_url, stage } from "$/env";
import { aws_monitor } from "$/kit/slack";
import {
  MANUAL_WIRE_REPENDED,
  resend_returned,
} from "$/payouts/resend-returned";
import { db } from "$/pg/db";
import { npo_admins } from "$/pg/queries/user";
import { npos } from "$/pg/schema/npo";

/** the account grants pay may have changed: payouts held after a returned
 * transfer go out again with the next grants run (a manual-wire npo's, with
 * the next wire). idempotent, so a retried
 * message moves nothing twice */
async function release_returned(npo_id: number) {
  const res = await resend_returned(npo_id);
  if (res.status === "none") return;
  const a =
    res.status === "resent"
      ? {
          type: "NOTICE" as const,
          title: `Returned payouts pending again for npo:${npo_id}`,
          body: res.manual_wire
            ? `a bank account was approved or made default, and the npo is paid by manual wire: ${MANUAL_WIRE_REPENDED}`
            : "a bank account was approved or made default: these payouts whose transfer came back are pending again and go out with the next grants run",
          fields: [{ name: "payout_ids", value: res.ids.join(", ") }],
        }
      : {
          type: "ERROR" as const,
          title: `Grants held for npo:${npo_id}`,
          body: `a bank account was approved or made default, but an earlier transfer to the npo came back or bounced, and its grants are held: ${res.reason}. if the recipient is not on record, a poll of Wise looks it up, and once found the hold lifts by itself, unless the transfer went to the current default account. in that case, or for any other reason, make a different account the npo's default, one the transfer was not sent to`,
        };
  try {
    await aws_monitor.send_alert({ ...a, from: `wise-returns:${stage}` });
  } catch (err) {
    report_error(err, { alert: a.title });
  }
}

async function send_banking_email(
  npo_id: number,
  template_data: Omit<banking.IData, "base_url">
) {
  const admins = await npo_admins(npo_id);
  if (admins.length === 0) return;
  const { node, subject } = banking.template({ ...template_data, base_url });
  await send_email_or_throw({ node, subject, to: admins.map((a) => a.email) });
}

/** tells everyone who gets the nonprofit's banking mail that an account was
 * added, made the default or deleted, so a change nobody on the team made is
 * noticed */
async function send_change_notice(
  change: banking.TChange,
  data: IBankingPayload
) {
  const admins = await npo_admins(data.npo_id);
  if (admins.length === 0) return;
  const [npo] = await db
    .select({ name: npos.name })
    .from(npos)
    .where(eq(npos.id, data.npo_id));
  const { node, subject } = banking.change_template({
    change,
    account: data.bank_summary ?? "",
    npo_name: npo?.name ?? "your organization",
    changed_at: data.changed_at,
    under_review: data.under_review,
  });
  await send_email_or_throw({ node, subject, to: admins.map((a) => a.email) });
}

export async function handle_banking_new_account(data: IBankingPayload) {
  await send_change_notice("added", data);
}

export async function handle_banking_deleted(data: IBankingPayload) {
  await send_change_notice("deleted", data);
}

export async function handle_banking_approved(data: IBankingPayload) {
  await release_returned(data.npo_id);
  await send_banking_email(data.npo_id, {
    action: "approved",
    account_summary: data.bank_summary ?? "",
  });
}

export async function handle_banking_rejected(data: IBankingPayload) {
  await send_banking_email(data.npo_id, {
    action: "rejected",
    account_summary: data.bank_summary ?? "",
    rejection_reason: data.rejection_reason,
  });
}

export async function handle_banking_set_default(data: IBankingPayload) {
  await release_returned(data.npo_id);
  await send_change_notice("default", data);
}

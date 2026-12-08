import { EMAILS } from "@better-giving/brand";
import type { ReactElement } from "react";
import { render } from "react-email";
import { report_error } from "#/errors/report";
import {
  can_send,
  cannot_send_reason,
  is_credential_refusal,
  refusal_reason,
  send_mail,
} from "$/email-transport";
import { stage } from "./env";

// how a mail leaves (zeptomail smtp, or the send_email binding on the
// cloudflare build) is `email-transport`; this module renders, decides what a
// failure means, and reports it.

const emoji = stage === "production" ? "😇" : "🧪";
const sender_name = `Better Giving ${emoji}`;
export const sender = `${sender_name} <${EMAILS.hi}>`;

// @react-email/render 2.1+ ships this selector; platform's react-email resolves
// an older render without it, so a marked data table would flatten to one run
const text_options = {
  htmlToTextOptions: {
    selectors: [
      { selector: '[data-text-format="dataTable"]', format: "dataTable" },
    ],
  },
};

interface IInput {
  node: ReactElement;
  to: string[];
  bcc?: string[];
  subject: string;
}

/**
 * off production a mail the credential can't send is not a failure: a preview
 * with a missing or stale SMTP_PASSWORD (or, on the cloudflare build, a sending
 * domain not yet verified) would otherwise fail every queued send and retry it
 * on backoff. production keeps every refusal.
 */
const skipped = (reason: string, subject: string) => {
  console.warn(`mail not sent (${reason}): ${subject}`);
  return {
    data: { id: "skipped", response: reason },
    error: null,
  };
};

export async function send_email(i: IInput) {
  if (stage !== "production" && !can_send()) {
    return skipped(cannot_send_reason, i.subject);
  }
  const [html, text] = await Promise.all([
    render(i.node),
    render(i.node, { plainText: true, ...text_options }),
  ]);

  // nodemailer rejects on failure, but callers treat sending as best-effort and
  // don't catch — keep failures non-fatal so a bounced receipt can't fail the
  // donation/auth flow that triggered it
  try {
    const sent = await send_mail({
      from: { name: sender_name, email: EMAILS.hi },
      to: i.to,
      bcc: i.bcc,
      subject: i.subject,
      html,
      text,
    });
    // own shape rather than the provider's, so callers logging `data.id` survive
    // the next provider swap. `id` is the Message-ID header.
    return { data: { id: sent.id, response: sent.response }, error: null };
  } catch (err) {
    if (stage !== "production" && is_credential_refusal(err)) {
      return skipped(refusal_reason, i.subject);
    }
    // reported here rather than at each call site: a swallowed refusal is
    // invisible everywhere else, and vercel's logs are not read until a donor
    // asks where their mail went. subject only — `to`/`bcc` are donor and admin
    // addresses, and a report is not a place for them.
    report_error(err, { subject: i.subject });
    return { data: null, error: err };
  }
}

/**
 * the send whose failure must not pass for success.
 *
 * a queued send has a retry or a send-once lease behind it, and both are driven
 * by the throw: a handler that returns normally tells qstash the mail is away
 * and stamps the row to match, so a refusal swallowed here is a mail lost for
 * good with the row asserting it went out.
 *
 * an action whose whole job is the mail (the dashboard receipt resend) catches
 * the throw and tells the user it failed. it reports what it catches too: a
 * render error throws before `send_email`'s report.
 *
 * off production a missing or refused credential resolves, as `send_email`
 * does (`skipped`).
 *
 * fire-and-forget callers keep `send_email` — a magic link, a webhook handler,
 * an action mailing on the side must not fail the flow that triggered them over
 * a bounced notification.
 */
export async function send_email_or_throw(i: IInput) {
  const { data, error } = await send_email(i);
  if (!data) throw error;
  return data;
}

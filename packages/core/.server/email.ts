import { EMAILS } from "@better-giving/brand";
import type { ReactElement } from "react";
import { render } from "react-email";
import { report_error } from "@/errors/report";
import {
  can_send,
  cannot_send_reason,
  is_credential_refusal,
  refusal_reason,
  send_mail,
} from "$/email-transport";
import { email as email_env } from "./env";

// how a mail leaves (zeptomail smtp, or the send_email binding on the
// cloudflare build) is `email-transport`; this module renders, decides what a
// failure means, and reports it.

export const sender = `${email_env.sender_name} <${EMAILS.hi}>`;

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

// reserved test domains that cannot receive mail
const RESERVED_DOMAINS = [
  "example.com",
  "example.org",
  "example.net",
  "test",
  "invalid",
] as const;

const is_reserved_recipient = (recipient: string): boolean => {
  const trimmed = recipient.trim();
  const angle = trimmed.match(/<([^<>]+)>\s*$/);
  const addr = (angle ? angle[1]! : trimmed).trim();
  const at = addr.lastIndexOf("@");
  if (at === -1) return false;
  const domain = addr
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");
  return RESERVED_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
};

/**
 * logs a skipped send without recipient addresses or subject text (which can
 * carry donor or honoree names) and resolves with the same shape as a sent
 * mail so queued jobs continue to downstream steps.
 */
const skipped = (reason: string) => {
  console.warn(`mail not sent (${reason})`);
  return {
    data: { id: "skipped", response: reason },
    error: null,
  };
};

export async function send_email(i: IInput) {
  let to = i.to;
  let bcc = i.bcc;

  if (email_env.skip_reserved) {
    to = i.to.filter((r) => !is_reserved_recipient(r));
    bcc = i.bcc?.filter((r) => !is_reserved_recipient(r));
    // send_mail requires at least one primary recipient; skip when every
    // primary address is a reserved test domain so staff BCC copies do not
    // fail validation or send copies of unsent mail
    if (i.to.length > 0 && to.length === 0) {
      return skipped("reserved test recipients");
    }
  }

  if (email_env.optional && !can_send()) {
    return skipped(cannot_send_reason);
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
      from: { name: email_env.sender_name, email: EMAILS.hi },
      to,
      bcc: bcc?.length ? bcc : undefined,
      subject: i.subject,
      html,
      text,
    });
    // own shape rather than the provider's, so callers logging `data.id` survive
    // the next provider swap. `id` is the Message-ID header.
    return { data: { id: sent.id, response: sent.response }, error: null };
  } catch (err) {
    if (email_env.optional && is_credential_refusal(err)) {
      return skipped(refusal_reason);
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
 * when `EMAIL_OPTIONAL=on`, a missing or refused credential resolves as
 * `skipped`. when `EMAIL_SKIP_RESERVED=on`, an email whose primary recipients
 * are all on reserved test domains resolves as `skipped` too.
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

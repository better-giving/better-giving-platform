import nodemailer from "nodemailer";
import { smtp } from "./env";

// how a rendered mail leaves the app: zeptomail over smtp here, the EMAIL
// send_email binding in `email-transport.workers.ts`. the cloudflare build
// swaps this module for that one (vite.config.ts WORKERS_SWAPS), so both
// export the same names, and every import of it spells `$/email-transport`.

// zeptomail; swapping providers means editing these three + the SMTP_PASSWORD
// secret. only the password is secret, so it's the only part kept in env.
const host = "smtp.zeptomail.com";
const port = 587; // starttls; 465 would need `secure: true`
const user = "emailapikey"; // zeptomail's fixed username — the token is the password

// no pooling: every invocation is a fresh serverless process, so a pool never
// gets reused and only risks holding the connection open past the response
const transport = nodemailer.createTransport({
  host,
  port,
  secure: false,
  auth: { user, pass: smtp.password },
});

export interface IMail {
  from: { name: string; email: string };
  to: string[];
  bcc?: string[];
  subject: string;
  html: string;
  text: string;
}

/** what a transport reports back; callers log `id` */
export interface IMailSent {
  id: string;
  response: string;
}

/** whether this transport has what it needs to send at all. off production a
 * mail it can't send is skipped, not failed (`email.ts`). */
export const can_send = (): boolean => !!smtp.password;

/** why `can_send` is false, for the skip log */
export const cannot_send_reason = "SMTP_PASSWORD not set";

/** a refused login: zeptomail answers a bad token with smtp 535, and nodemailer
 * tags the failure EAUTH */
export const is_credential_refusal = (err: unknown) =>
  typeof err === "object" &&
  err !== null &&
  ((err as { code?: unknown }).code === "EAUTH" ||
    (err as { responseCode?: unknown }).responseCode === 535);

/** the reason logged when `is_credential_refusal` skips a send */
export const refusal_reason = "credential refused";

export const send_mail = async (m: IMail): Promise<IMailSent> => {
  const info = await transport.sendMail({
    from: `${m.from.name} <${m.from.email}>`,
    to: m.to,
    bcc: m.bcc,
    subject: m.subject,
    html: m.html,
    text: m.text,
  });
  return { id: info.messageId, response: info.response };
};

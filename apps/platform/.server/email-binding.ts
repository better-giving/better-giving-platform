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

// the Email Service side of `email-transport`, with the binding handed in so a
// test can pass a fake. `email-transport.ts` reaches the real one.
// shape and error codes: developers.cloudflare.com/email-service/api/send-emails/workers-api/

/** the part of the `send_email` binding this module calls */
export interface IEmailBinding {
  send(message: {
    from: { email: string; name: string };
    to: string[];
    bcc?: string[];
    subject: string;
    html: string;
    text: string;
  }): Promise<{ messageId: string }>;
}

/** the codes that mean this account cannot send from this address yet: the
 * sending domain is not onboarded, verified or active. nothing about the mail
 * itself is wrong, so off production it is skipped like a refused smtp login
 * is. every other code (a bad recipient, a rate limit, a delivery failure)
 * stays a failure on every stage. */
const SENDER_NOT_READY = new Set([
  "E_SENDER_NOT_VERIFIED",
  "E_SENDER_DOMAIN_NOT_AVAILABLE",
  "E_SENDER_DOMAIN_NOT_CONFIGURED",
  "E_EMAIL_SENDING_NOT_READY",
]);

export const email_binding_transport = (
  binding: () => IEmailBinding | undefined
) => ({
  /** a stage with no binding cannot send; an unverified domain surfaces on the
   * first send, as a code from the binding */
  can_send: () => !!binding(),
  cannot_send_reason: "EMAIL binding not set",

  is_credential_refusal: (err: unknown) => {
    const code = (err as { code?: unknown } | null)?.code;
    return typeof code === "string" && SENDER_NOT_READY.has(code);
  },
  refusal_reason: "sending domain not verified",

  send_mail: async (m: IMail): Promise<IMailSent> => {
    const b = binding();
    if (!b) throw new Error("EMAIL binding not set");
    try {
      const sent = await b.send({
        from: m.from,
        to: m.to,
        bcc: m.bcc?.length ? m.bcc : undefined,
        subject: m.subject,
        html: m.html,
        text: m.text,
      });
      return { id: sent.messageId, response: "cloudflare email service" };
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (typeof code === "string" && SENDER_NOT_READY.has(code)) {
        // the one failure with a known cause and a fix outside the code
        console.error(
          `mail not sent (${code}): verify ${m.from.email}'s domain in Cloudflare Email Service: ${m.subject}`
        );
      }
      throw err;
    }
  },
});

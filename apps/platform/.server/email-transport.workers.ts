import { env } from "cloudflare:workers";
import { email_binding_transport } from "./email-binding";
import type { IMail, IMailSent } from "./email-transport";

// the cloudflare build's `email-transport` (vite.config.ts WORKERS_SWAPS): mail
// goes out through the EMAIL send_email binding (Cloudflare Email Service).
const t = email_binding_transport(() => env.EMAIL);

export const {
  can_send,
  cannot_send_reason,
  is_credential_refusal,
  refusal_reason,
  send_mail,
} = t;
export type { IMail, IMailSent };

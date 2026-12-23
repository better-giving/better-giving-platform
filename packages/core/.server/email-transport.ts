import { worker_bindings } from "./cloudflare";
import {
  email_binding_transport,
  type IMail,
  type IMailSent,
} from "./email-binding";

// how a rendered mail leaves the app: through the EMAIL send_email binding
// (Cloudflare Email Service). outside workerd there is no binding, so a script
// can import this module and `can_send` is false.
const t = email_binding_transport(() => worker_bindings()?.EMAIL);

export const {
  can_send,
  cannot_send_reason,
  is_credential_refusal,
  refusal_reason,
  send_mail,
} = t;
export type { IMail, IMailSent };

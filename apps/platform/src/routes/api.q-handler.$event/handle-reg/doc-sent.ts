import { registration_document } from "emails";
import type { IRegDocSentPayload } from "@/queue";
import { routes } from "@/reg/routes";
import { send_email_or_throw } from "$/email";
import { base_url } from "$/env";
import { reg_get } from "$/pg/queries/registration";

/** mails the applicant the document staff just sent for signing. the row is
 * read again: staff can have rejected the application or sent the document
 * again, and the applicant can have signed it, while the message waited */
export async function handle_reg_doc_sent(p: IRegDocSentPayload) {
  const reg = await reg_get(p.id);
  if (reg?.status !== "02") return;
  const [sent_at, signed] =
    p.doc === "w9"
      ? [reg.w9_sent_at, reg.o_w9_doc_eid]
      : [reg.fsa_released_at, reg.o_fsa_signed_doc_url];
  if (sent_at !== p.sent_at || signed) return;

  const { node, subject } = registration_document.template({
    doc: p.doc,
    registrant_first_name: reg.r_first_name || "there",
    org_name: reg.o_name || undefined,
    sign_url: new URL(
      `/register/${reg.id}/${routes.sign}`,
      base_url
    ).toString(),
  });
  const res = await send_email_or_throw({ node, subject, to: [reg.r_id] });
  console.info(res.id);
}

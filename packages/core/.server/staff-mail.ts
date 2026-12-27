import { PLACEHOLDER_EMAIL } from "@/donations/schema";
import { staff_mail } from "./env";

type StaffList = "activity" | "grants" | "inbox";

/** the recipients and subject of a mail that goes to staff alone */
export const to_staff = (list: StaffList, subject: string) => ({
  to: staff_mail[list],
  subject: staff_mail.subject_prefix
    ? `${staff_mail.subject_prefix} ${subject}`
    : subject,
});

/** the recipients and subject of a mail to a donor. staff get it when the
 * donor's address never came */
export const to_donor = (email: string, subject: string) =>
  email === PLACEHOLDER_EMAIL
    ? to_staff("inbox", subject)
    : { to: [email], subject };

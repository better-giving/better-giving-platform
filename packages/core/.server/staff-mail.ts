import { staff_mail } from "./env";

type StaffList = "activity" | "grants" | "inbox";

/** the recipients and subject of a mail that goes to staff alone */
export const to_staff = (list: StaffList, subject: string) => ({
  to: staff_mail[list],
  subject: staff_mail.subject_prefix
    ? `${staff_mail.subject_prefix} ${subject}`
    : subject,
});

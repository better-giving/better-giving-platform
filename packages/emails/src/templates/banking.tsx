import { flat_colors } from "@better-giving/brand/flat";
import type { ReactNode } from "react";
import { Text } from "react-email";
import { ErrorBand } from "../components/error-band";
import { KeyValue, KeyValues, label_text } from "../components/key-value";
import { Link } from "../components/link";
import { MailTo } from "../components/mail-to";
import { PublicLayout } from "../components/public-layout";
import { TextColon } from "../components/text-colon";
import { APP_NAME, EMAILS } from "../constants";

type Action = "rejected" | "approved";

export interface IData {
  /** the sending environment's origin, no trailing slash; every app link is built on it */
  base_url: string;
  action: Action;
  account_summary: string;
  rejection_reason?: string;
}

const statuses: Record<Action, ReactNode> = {
  rejected: <span style={{ color: flat_colors.destructive }}>Rejected</span>,
  approved: "Approved",
};

const subjects: Record<Action, string> = {
  approved: `${APP_NAME}: Your banking application has been approved`,
  rejected: `${APP_NAME}: Your banking application update`,
};

function Jsx({ action, account_summary, rejection_reason }: IData) {
  const reason = action === "rejected" && rejection_reason;
  return (
    <PublicLayout>
      <Text>Hi,</Text>
      <Text>Thank you for submitting your bank details.</Text>
      <KeyValues margin={reason ? "14px 0 0" : undefined}>
        {account_summary && (
          <KeyValue label="Account" value={account_summary} />
        )}
        <KeyValue label="Status" value={statuses[action]} />
      </KeyValues>

      {reason && (
        <>
          <div style={{ ...label_text, padding: "2px 0 6px" }}>
            Reason
            <TextColon />
          </div>
          <ErrorBand style={{ margin: "0 0 16px" }}>{reason}</ErrorBand>
        </>
      )}
      <Text style={{ marginTop: 4 }}>
        We shall be in touch regarding any further action you may need to take,
        but if you have any questions about this update, please email{" "}
        <MailTo email={EMAILS.hi} />
      </Text>
    </PublicLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject: subjects[data.action],
  };
};

export type TChange = "added" | "default" | "deleted";

export interface IChange {
  change: TChange;
  /** the account as the banking page lists it; blank when it isn't known */
  account: string;
  npo_name: string;
  /** iso; undefined on a message sent before this was recorded */
  changed_at?: string;
  /** an added account staff have yet to decide on */
  under_review?: boolean;
  /** when the mail goes out, which decides whether it says "today" */
  now?: Date;
}

const change_subjects: Record<TChange, string> = {
  added: `${APP_NAME}: Bank account added`,
  default: `${APP_NAME}: Default bank account changed`,
  deleted: `${APP_NAME}: Bank account removed`,
};

const ZONE = "America/Los_Angeles";

const day_of = (d: Date) =>
  d.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: ZONE,
  });

/** a mail the queue had to send again can go out the day after the change */
const when_of = (changed_at: string, now: Date) => {
  const at = new Date(changed_at);
  const day = day_of(at);
  const time = at
    .toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone: ZONE,
    })
    // newer runtimes put a narrow no-break space before AM and PM
    .replace(/\s/g, " ");
  const today = day === day_of(now) ? "today, " : "on ";
  return `This happened ${today}${day}, at ${time} Pacific Time.`;
};

const what_of = ({ change, account, npo_name }: IChange) => {
  const it = account.trim() || "A bank account";
  if (change === "default") {
    return `${it} is now the default bank account for ${npo_name}.`;
  }
  return change === "added"
    ? `${it} was added to the bank accounts for ${npo_name}.`
    : `${it} was removed from the bank accounts for ${npo_name}.`;
};

function ChangeJsx(data: IChange) {
  return (
    <PublicLayout
      social_links={false}
      reason={`You received this email because you are on the team for ${data.npo_name} on ${APP_NAME}.`}
    >
      <Text>Hi,</Text>
      <Text style={{ marginBottom: 4 }}>{what_of(data)}</Text>
      {data.changed_at && (
        <Text style={{ marginTop: 0, color: flat_colors.gray_11 }}>
          {when_of(data.changed_at, data.now ?? new Date())}
        </Text>
      )}
      {data.change === "added" && data.under_review && (
        <Text>
          {APP_NAME} staff review the account before any payout goes to it. Your
          team gets an email with their decision.
        </Text>
      )}
      <Text style={{ marginTop: 24, fontSize: 16, lineHeight: "24px" }}>
        If you did not make this change, reply to this email or write to{" "}
        <Link href={`mailto:${EMAILS.hi}`} style={{ textDecoration: "none" }}>
          {EMAILS.hi}
        </Link>{" "}
        right away.
      </Text>
    </PublicLayout>
  );
}

/** tells the team an account was added, made the default or removed */
export const change_template = (data: IChange) => ({
  node: <ChangeJsx {...data} />,
  subject: change_subjects[data.change],
});

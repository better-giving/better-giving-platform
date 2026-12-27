import { flat_colors } from "@better-giving/brand/flat";
import type { ReactNode } from "react";
import { Text } from "react-email";
import { ErrorBand } from "../components/error-band";
import { KeyValue, KeyValues, label_text } from "../components/key-value";
import { MailTo } from "../components/mail-to";
import { PublicLayout } from "../components/public-layout";
import { TextColon } from "../components/text-colon";
import { APP_NAME, EMAILS } from "../constants";

type Action = "rejected" | "approved" | "default" | "new";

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
  default: "Set to default",
  new: "Submitted for review",
};

const subjects: Record<Action, string> = {
  new: `${APP_NAME}: new banking details`,
  approved: `${APP_NAME}: Your banking application has been approved`,
  rejected: `${APP_NAME}: Your banking application update`,
  default: `${APP_NAME}: Banking application received`,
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
      {action !== "default" && (
        <Text style={{ marginTop: 4 }}>
          We shall be in touch regarding any further action you may need to
          take, but if you have any questions about this update, please email{" "}
          <MailTo email={EMAILS.hi} />
        </Text>
      )}
    </PublicLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject: subjects[data.action],
  };
};

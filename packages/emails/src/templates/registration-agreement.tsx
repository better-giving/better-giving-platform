import { flat_colors } from "@better-giving/brand/flat";
import { Button, Text } from "react-email";
import { MailTo } from "../components/mail-to";
import { PublicLayout } from "../components/public-layout";
import { EMAILS } from "../constants";

export interface IData {
  registrant_first_name: string;
  /** absent: the mail says "your organization" in its own sentences */
  org_name?: string;
  /** the applicant also signs a w-9 on the way */
  w9?: boolean;
  /** the application's signing page */
  sign_url: string;
}

function Jsx({ registrant_first_name, org_name, w9, sign_url }: IData) {
  return (
    <PublicLayout type="registration">
      <Text>Hi {registrant_first_name},</Text>
      <Text>
        The application for {org_name || "your organization"} passed our review.
        The last step is to sign the fiscal sponsorship agreement. Once you sign
        it, you're approved.
      </Text>
      <Button
        href={sign_url}
        style={{
          display: "block",
          width: "100%",
          textAlign: "center",
          backgroundColor: flat_colors.primary,
          color: flat_colors.primary_fg,
          fontWeight: 600,
          fontSize: 16,
          padding: "14px 0",
          borderRadius: 6,
          margin: "24px 0",
        }}
      >
        Go to your agreement
      </Button>
      <Text>
        We'll ask a few questions about your organization and project first,
        because the answers go into the agreement.
        {w9 && " You'll also fill in and sign a W-9, the IRS tax form."}
      </Text>
      <Text>
        If you have any questions at all, just get in touch at{" "}
        <MailTo email={EMAILS.hi} />
      </Text>
    </PublicLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject: "Your fiscal sponsorship agreement is ready to sign",
  };
};

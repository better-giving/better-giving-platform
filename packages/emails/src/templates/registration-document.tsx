import { flat_colors } from "@better-giving/brand/flat";
import { Button, Text } from "react-email";
import { MailTo } from "../components/mail-to";
import { PublicLayout } from "../components/public-layout";
import { EMAILS } from "../constants";

export interface IData {
  /** a w-9, or the fiscal sponsorship agreement */
  doc: "w9" | "fsa";
  registrant_first_name: string;
  /** absent: the mail says "your organization" in its own sentences */
  org_name?: string;
  /** the application's signing page */
  sign_url: string;
}

function Jsx({ doc, registrant_first_name, org_name, sign_url }: IData) {
  const org = org_name || "your organization";
  return (
    <PublicLayout type="registration">
      <Text>Hi {registrant_first_name},</Text>
      {doc === "w9" ? (
        <>
          <Text>
            To finish reviewing the application for {org}, we need a signed W-9,
            the IRS tax form.
          </Text>
          <Text>
            Grants can count as taxable income. The W-9 gives us the name and
            tax number to report them to the IRS.
          </Text>
        </>
      ) : (
        <>
          <Text>
            To finish reviewing the application for {org}, we need your signed
            fiscal sponsorship agreement.
          </Text>
          <Text>
            This makes Better Giving your sponsor. We receive tax-deductible
            donations for your work and pay them to you as grants.
          </Text>
        </>
      )}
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
        {doc === "w9" ? "Sign your W-9" : "Sign your agreement"}
      </Button>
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
    subject:
      data.doc === "w9"
        ? "Your W-9 is ready to sign"
        : "Your fiscal sponsorship agreement is ready to sign",
  };
};

import { flat_colors } from "@better-giving/brand/flat";
import { Button, Text } from "react-email";
import { PublicLayout } from "../components/public-layout";
import { APP_NAME } from "../constants";

export interface IData {
  /** the confirm page with its token */
  url: string;
  /** the account as the banking page lists it */
  account: string;
  npo_name: string;
  /** the time the request has left, e.g. "72 hours" */
  expires_in: string;
}

function Jsx({ url, account, npo_name, expires_in }: IData) {
  return (
    <PublicLayout
      social_links={false}
      reason={`You received this email because a bank account was requested for ${npo_name} under your email address.`}
    >
      <Text>Hi,</Text>
      <Text>
        A request was made from your organization's website to add {account} as
        a payout account for {npo_name}.
      </Text>
      <Text>
        If you made this request, confirm it below. {APP_NAME} staff then review
        the account before any payout goes to it.
      </Text>
      <Button
        href={url}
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
        Review the request
      </Button>
      <Text>
        This link expires in {expires_in}. If you didn't make this request,
        ignore this email: the account won't be added.
      </Text>
    </PublicLayout>
  );
}

export const template = (data: IData) => ({
  node: <Jsx {...data} />,
  subject: `${APP_NAME}: Confirm a new payout account for ${data.npo_name}`,
});

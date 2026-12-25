import type { ReactNode } from "react";
import { Text } from "react-email";
import { ActionButton } from "../components/action-button";
import { Link } from "../components/link";
import { PublicLayout } from "../components/public-layout";
import { QuotedMessage } from "../components/quoted-message";
import { ReasonLine } from "../components/reason-line";
import { APP_NAME } from "../constants";
import { format_usd, one_line, plural } from "../helpers";

/** what every email to a supporter about their own campaign needs */
export interface ICampaignMail {
  /** the supporter's first name */
  to_name: string;
  npo_name: string;
  campaign_name: string;
  /** full url of the button's page */
  url: string;
}

/** `url` is the public page, also shown as the link to share */
export type IApproved = ICampaignMail;
/** `url` is the public page */
export type IChangesApproved = ICampaignMail;

export interface IDeclined extends ICampaignMail {
  /** what the nonprofit wrote, plain text; blank counts as none */
  message?: string;
}

export interface IEnded extends IDeclined {
  /** formatted date */
  ended_on: string;
  /** in US dollars */
  raised_usd: number;
  donors: number;
}

interface ISupporterMailLayout extends ICampaignMail {
  action: string;
  children: ReactNode;
  after?: ReactNode;
}

function SupporterMailLayout({
  to_name,
  url,
  action,
  children,
  after,
}: ISupporterMailLayout) {
  return (
    <PublicLayout
      type="fund"
      reason={
        <ReasonLine>
          You received this email because you started a campaign on {APP_NAME}.
        </ReasonLine>
      }
    >
      <Text>Hi {to_name},</Text>
      {children}
      <ActionButton href={url}>{action}</ActionButton>
      {after}
    </PublicLayout>
  );
}

interface IAnswer {
  /** what the nonprofit did, a sentence without its full stop */
  children: string;
  message?: string;
}

/** what the nonprofit did, then its message when it left one */
function Answer({ children, message }: IAnswer) {
  if (!message?.trim()) return <Text>{children}.</Text>;
  return (
    <>
      <Text>{children} and sent you this message:</Text>
      <QuotedMessage>{message}</QuotedMessage>
    </>
  );
}

/** the nonprofit approved the campaign, so it is public */
export const approved = (data: IApproved) => ({
  node: (
    <SupporterMailLayout
      {...data}
      action="View your page"
      after={
        <Text>
          You can still edit the page. Your changes show once {data.npo_name}{" "}
          approves them.
        </Text>
      }
    >
      <Text>{data.npo_name} approved your page. Donors can give now.</Text>
      <Text>
        Share your link:
        <br />
        <Link
          href={data.url}
          style={{
            textDecoration: "underline",
            overflowWrap: "anywhere",
            // for clients that don't know "anywhere"
            wordBreak: "break-word",
          }}
        >
          {data.url}
        </Link>
      </Text>
    </SupporterMailLayout>
  ),
  subject: `Your campaign is live: ${one_line(data.campaign_name)}`,
});

/** the nonprofit declined the campaign, which stays hidden */
export const declined = (data: IDeclined) => ({
  node: (
    <SupporterMailLayout {...data} action="Edit campaign">
      <Answer message={data.message}>
        {`${data.npo_name} declined your page`}
      </Answer>
      <Text>Your page is still hidden. You can edit it and send it again.</Text>
    </SupporterMailLayout>
  ),
  subject: `Your campaign was declined: ${one_line(data.campaign_name)}`,
});

/** the nonprofit approved changes to a live campaign */
export const changes_approved = (data: IChangesApproved) => ({
  node: (
    <SupporterMailLayout {...data} action="View your page">
      <Text>{data.npo_name} approved your changes. Donors see them now.</Text>
    </SupporterMailLayout>
  ),
  subject: `Your changes are live: ${one_line(data.campaign_name)}`,
});

/** the nonprofit declined changes to a campaign, which stays live */
export const changes_declined = (data: IDeclined) => ({
  node: (
    <SupporterMailLayout {...data} action="Edit campaign">
      <Answer message={data.message}>
        {`${data.npo_name} declined your changes`}
      </Answer>
      <Text>
        Your live page stays as it was and still takes gifts. You can edit it
        and send new changes.
      </Text>
    </SupporterMailLayout>
  ),
  subject: `Your changes were declined: ${one_line(data.campaign_name)}`,
});

/** the nonprofit ended the campaign for good */
export const ended = (data: IEnded) => ({
  node: (
    <SupporterMailLayout {...data} action="View your page">
      <Answer message={data.message}>
        {`${data.npo_name} ended your campaign on ${data.ended_on}`}
      </Answer>
      <Text>Your campaign takes no more gifts and can't be reopened.</Text>
      <Text>
        {data.raised_usd > 0 && (
          <>
            Your page raised {format_usd(data.raised_usd)} from{" "}
            {plural(data.donors, "donor")} for {data.npo_name}.{" "}
          </>
        )}
        Anyone with the link can still see it.
      </Text>
    </SupporterMailLayout>
  ),
  subject: `Your campaign has ended: ${one_line(data.campaign_name)}`,
});

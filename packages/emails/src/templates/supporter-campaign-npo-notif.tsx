import type { ReactNode } from "react";
import { Text } from "react-email";
import { ActionButton } from "../components/action-button";
import { PublicLayout } from "../components/public-layout";
import { ReasonLine } from "../components/reason-line";
import { APP_NAME } from "../constants";
import { format_usd, one_line } from "../helpers";

/** what every email to a nonprofit's admin about a supporter's campaign needs */
export interface ICampaignNpoMail {
  /** the admin's first name */
  to_name: string;
  npo_name: string;
  campaign_name: string;
  /** the supporter who wrote the campaign, full name */
  supporter_name: string;
  /** full url of the page where the admin answers */
  url: string;
}

export interface IRequested extends ICampaignNpoMail {
  /** in US dollars; absent: the campaign has no goal, or smart milestones */
  goal_usd?: number;
  /** formatted date; absent: the campaign has no end date */
  ends_on?: string;
}

export interface IReminder extends ICampaignNpoMail {
  /** what waits for an answer: a new campaign, or changes to a live one */
  kind: "campaign" | "changes";
  /** formatted date */
  sent_on: string;
}

/** the campaign form's fields as the email names them, in the form's order */
const FIELDS = {
  name: "name",
  story: "story",
  videos: "videos",
  photo: "photo",
  goal: "goal",
  end_date: "end date",
  suggested_amounts: "suggested amounts",
};

export type TCampaignField = keyof typeof FIELDS;

export interface IChangesRequested extends ICampaignNpoMail {
  /** in any order */
  changed: TCampaignField[];
}

const MAX_NAMED_FIELDS = 3;

/** "name, story and goal"; undefined when none, or too many to name */
const named_fields = (changed: TCampaignField[]): string | undefined => {
  const names = (Object.keys(FIELDS) as TCampaignField[])
    .filter((field) => changed.includes(field))
    .map((field) => FIELDS[field]);
  if (names.length === 0 || names.length > MAX_NAMED_FIELDS) return;
  const last = names[names.length - 1];
  const rest = names.slice(0, -1);
  return rest.length > 0 ? `${rest.join(", ")} and ${last}` : last;
};

/** undefined when the campaign has neither */
const goal_and_end = ({ goal_usd, ends_on }: IRequested) => {
  const facts = [
    goal_usd && `has a ${format_usd(goal_usd)} goal`,
    ends_on && `ends ${ends_on}`,
  ].filter(Boolean);
  return facts.length > 0 ? `The campaign ${facts.join(" and ")}.` : undefined;
};

interface INpoMailLayout extends ICampaignNpoMail {
  action: string;
  children: ReactNode;
}

function NpoMailLayout({
  to_name,
  npo_name,
  url,
  action,
  children,
}: INpoMailLayout) {
  return (
    <PublicLayout
      type="fund"
      reason={
        <ReasonLine>
          You received this email because you manage {npo_name} on {APP_NAME}.
        </ReasonLine>
      }
    >
      <Text>Hi {to_name},</Text>
      {children}
      <ActionButton href={url}>{action}</ActionButton>
    </PublicLayout>
  );
}

/** a supporter sent a new campaign for approval */
export const requested = (data: IRequested) => {
  const facts = goal_and_end(data);
  return {
    node: (
      <NpoMailLayout {...data} action="Review campaign">
        <Text>
          {data.supporter_name} wrote a campaign page for {data.npo_name}. It
          stays hidden and takes no gifts until you approve it.
        </Text>
        {facts && <Text>{facts}</Text>}
      </NpoMailLayout>
    ),
    subject: `New campaign to review: ${one_line(data.campaign_name)}`,
  };
};

/** a new campaign, or changes to one, still has no answer */
export const reminder = (data: IReminder) => ({
  node:
    data.kind === "campaign" ? (
      <NpoMailLayout {...data} action="Review campaign">
        <Text>
          {data.supporter_name} sent this campaign on {data.sent_on}. It stays
          hidden until you approve it.
        </Text>
      </NpoMailLayout>
    ) : (
      <NpoMailLayout {...data} action="Review changes">
        <Text>
          {data.supporter_name} sent changes to this campaign on {data.sent_on}.
          Donors keep seeing the live page as it is until you approve.
        </Text>
      </NpoMailLayout>
    ),
  subject: `Still waiting for you: ${one_line(data.campaign_name)}`,
});

/** a supporter sent changes to a live campaign for approval */
export const changes_requested = (data: IChangesRequested) => {
  const fields = named_fields(data.changed);
  return {
    node: (
      <NpoMailLayout {...data} action="Review changes">
        <Text>
          {data.supporter_name} wants to change{" "}
          {fields ? `the ${fields} of ` : ""}their campaign for {data.npo_name}.
        </Text>
        <Text>
          Donors keep seeing the live page as it is until you approve.
        </Text>
      </NpoMailLayout>
    ),
    subject: `Changes to review: ${one_line(data.campaign_name)}`,
  };
};

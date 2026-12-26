import { flat_colors } from "@better-giving/brand/flat";
import { Text } from "react-email";
import { Amount } from "../components/amount";
import { Code } from "../components/code";
import { KeyValue, KeyValues } from "../components/key-value";
import { MailTo } from "../components/mail-to";
import { PublicLayout } from "../components/public-layout";
import { TitledMessage } from "../components/quoted-message";
import { UtcDate } from "../components/utc-date";
import { APP_NAME, EMAILS } from "../constants";
import { format_amount } from "../helpers";
import type { IDonation, IDonor } from "../types";

export interface IData extends IDonation {
  from: IDonor;
  message: string;
}

function Jsx(d: IData) {
  return (
    <PublicLayout type="donation">
      <Text>
        {d.from.full_name} has sent {d.to_name} a private message with a
        donation via {APP_NAME}.
      </Text>

      <KeyValues>
        <KeyValue label="Amount" value={<Amount {...d.amount} />} />
        <KeyValue label="Transaction ID" value={<Code>{d.id}</Code>} />
        <KeyValue
          label="Transaction date"
          value={<UtcDate>{d.date}</UtcDate>}
        />
      </KeyValues>

      <TitledMessage title={`Message from ${d.from.first_name}`}>
        {d.message}
      </TitledMessage>

      <Text
        style={{
          marginTop: 10,
          fontSize: 12,
          color: flat_colors.gray_11,
          lineHeight: 1.4,
        }}
      >
        This message was sent to you through {APP_NAME}. If you have any
        questions or concerns, please email <MailTo email={EMAILS.support} />
      </Text>
    </PublicLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject: `Private message from ${data.from.full_name} with ${format_amount(data.amount)} donation`,
  };
};

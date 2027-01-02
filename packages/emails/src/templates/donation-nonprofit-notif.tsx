import { flat_colors } from "@better-giving/brand/flat";
import { Text } from "react-email";
import { Amount } from "../components/amount";
import { Code } from "../components/code";
import { SectionHeading } from "../components/heading";
import { KeyValue, KeyValues } from "../components/key-value";
import { MailTo } from "../components/mail-to";
import { PublicLayout } from "../components/public-layout";
import { TitledMessage } from "../components/quoted-message";
import { UtcDate } from "../components/utc-date";
import { EMAILS } from "../constants";
import type { IDonation, IDonor } from "../types";

export interface IData extends IDonation {
  /** the sending environment's origin, no trailing slash; every app link is built on it */
  base_url: string;
  to_id: string;
  is_recurring?: boolean;
  /** label for the Item row when the gift isn't a bank transfer or online gift (e.g. "Stocks", "IRA / QCD") */
  gift_type?: string;
  from?: IDonor;
  from_private_msg_to_to?: string;
  /** the gift reached us before `date`, the day staff recorded it */
  received_before?: boolean;
}

const item = (d: IData) => {
  if (d.bank_transfer) return `Donation by ${d.bank_transfer}`;
  if (d.gift_type) return d.gift_type;
  return d.is_recurring ? "Online recurring donation" : "Online donation";
};

function Jsx(d: IData) {
  return (
    <PublicLayout type="donation">
      <Text>Hi,</Text>
      <Text>
        {d.to_name} has received a donation via Better Giving. You can also see
        a record of this donation in your Better Giving dashboard.
        {d.bank_transfer &&
          " This confirms the gift. It isn't a payout to your bank account."}
      </Text>
      <KeyValues>
        <KeyValue label="Quantity" value={<Amount {...d.amount} />} />
        <KeyValue label="Item" value={item(d)} />
        {d.program_name && <KeyValue label="Program" value={d.program_name} />}
        <KeyValue label="Transaction ID" value={<Code>{d.id}</Code>} />
        <KeyValue
          label={
            d.bank_transfer || d.received_before
              ? "Date recorded"
              : "Transaction date"
          }
          value={<UtcDate>{d.date}</UtcDate>}
        />
      </KeyValues>

      {d.from && (
        <>
          <SectionHeading>Donor details</SectionHeading>
          <KeyValues margin="0 0 16px">
            <KeyValue label="Full name" value={d.from.full_name} />
            {d.from.address && (
              <KeyValue label="Address" value={d.from.address} />
            )}
          </KeyValues>
        </>
      )}

      {d.from_private_msg_to_to && (
        <TitledMessage
          title={`A private message from ${d.from?.first_name || "the donor"}`}
        >
          {d.from_private_msg_to_to}
        </TitledMessage>
      )}

      <Text
        style={{
          marginTop: 10,
          fontSize: 12,
          color: flat_colors.gray_11,
          lineHeight: 1.4,
        }}
      >
        For donor's tax purposes, no goods or services were provided in exchange
        for this donation. If you have any questions, please email{" "}
        <MailTo email={EMAILS.support} />
      </Text>
    </PublicLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject: `Donation to ${data.to_name}`,
  };
};

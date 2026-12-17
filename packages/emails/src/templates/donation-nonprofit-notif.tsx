import { flat_colors } from "@better-giving/brand/flat";
import { Text } from "react-email";
import { Hr } from "../components/hr";
import { KeyValue } from "../components/key-value";
import { MailTo } from "../components/mail-to";
import { PublicLayout } from "../components/public-layout";
import { EMAILS } from "../constants";
import { format_amount } from "../helpers";
import type { IDonation, IDonor } from "../types";

export interface IData extends IDonation {
  /** the sending environment's origin, no trailing slash; every app link is built on it */
  base_url: string;
  to_id: string;
  is_recurring?: boolean;
  from?: IDonor;
  from_private_msg_to_to?: string;
}

const item = (d: IData) => {
  if (d.bank_transfer) return `Donation by ${d.bank_transfer}`;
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
      <KeyValue label="Transaction ID" value={d.id} />
      <KeyValue
        label={d.bank_transfer ? "Date recorded" : "Transaction date"}
        value={d.date}
      />
      <KeyValue label="Item" value={item(d)} />
      <KeyValue label="Quantity" value={format_amount(d.amount)} />
      {d.program_name && <KeyValue label="Program" value={d.program_name} />}

      {d.from && (
        <>
          <h2 style={{ fontSize: 16, marginTop: 20 }}>Donor details</h2>
          <KeyValue label="Full name" value={d.from.full_name} />
          {d.from.address && (
            <KeyValue label="Address" value={d.from.address} />
          )}
        </>
      )}

      {d.from_private_msg_to_to && (
        <>
          <Hr />
          <h2 style={{ fontSize: 14, marginBottom: 0 }}>
            A private message from {d.from?.first_name || "the donor"}
          </h2>
          <Text style={{ marginTop: 4 }}>{d.from_private_msg_to_to}</Text>
        </>
      )}

      <Text
        style={{
          marginTop: 10,
          fontSize: 12,
          color: flat_colors.gray_11,
          lineHeight: 1.4,
        }}
      >
        For donor's tax purposes, no goods or services are provided in exchange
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

import { flat_colors } from "@better-giving/brand/flat";
import { Text } from "react-email";
import { Money } from "../components/amount";
import { Code } from "../components/code";
import { ErrorBand } from "../components/error-band";
import { KeyValue, KeyValues } from "../components/key-value";
import { MailTo } from "../components/mail-to";
import { PublicLayout } from "../components/public-layout";
import { APP_NAME, EMAILS } from "../constants";
import type { IMoney } from "../types";

export interface IData {
  donor_first_name: string;
  recipient_name: string;
  /** the processor's words, or ours when it gave none */
  reason: string;
  /** the processor's id for the payment or its setup, for the donor to quote
   * to us */
  reference?: string;
  /** a crypto gift too small to process: what came in, and the
   * processor's minimum for the coin */
  below_minimum?: { paid: IMoney; minimum: IMoney };
}

function Jsx({
  donor_first_name,
  recipient_name,
  reason,
  reference,
  below_minimum,
}: IData) {
  return (
    <PublicLayout type="donation">
      <Text>Hi {donor_first_name},</Text>
      <Text>We were unable to process your donation to {recipient_name}.</Text>
      <ErrorBand>{reason}</ErrorBand>
      {below_minimum && (
        <KeyValues>
          <KeyValue label="Paid" value={<Money {...below_minimum.paid} />} />
          <KeyValue
            label="Minimum"
            value={<Money {...below_minimum.minimum} />}
          />
        </KeyValues>
      )}
      <Text>
        We appreciate your intention to support our cause and would like to
        connect to resolve this issue. Please reach out to us via{" "}
        <MailTo email={EMAILS.hi} />.
      </Text>
      {reference && (
        <KeyValues>
          <KeyValue label="Reference" value={<Code>{reference}</Code>} />
        </KeyValues>
      )}
      <Text>Thank you for your understanding and generosity.</Text>
      <Text style={{ margin: 0 }}>Sincerely,</Text>
      <Text
        style={{
          margin: 0,
          marginBottom: 20,
          fontWeight: 600,
          color: flat_colors.primary,
        }}
      >
        The {APP_NAME} Team
      </Text>
    </PublicLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject: `Donation for ${data.recipient_name} failed`,
  };
};

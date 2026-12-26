import { Amount } from "../components/amount";
import { Code } from "../components/code";
import { KeyValue, KeyValues } from "../components/key-value";
import { PlatformLayout } from "../components/platform-layout";
import { UtcDate } from "../components/utc-date";
import type { IAmount } from "../types";

export interface IData {
  id: string;
  date: string; // pretty-utc
  amount: IAmount;
  to_name: string;
  to_id: string;
  is_recurring?: boolean;
}

function Jsx(d: IData) {
  return (
    <PlatformLayout>
      <KeyValues>
        <KeyValue label="Donation ID" value={<Code>{d.id}</Code>} />
        <KeyValue label="Donation date" value={<UtcDate>{d.date}</UtcDate>} />
        <KeyValue label="Nonprofit ID" value={<Code>{d.to_id}</Code>} />
        <KeyValue label="Nonprofit name" value={d.to_name} />
        <KeyValue label="Amount" value={<Amount {...d.amount} />} />
      </KeyValues>
    </PlatformLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject: data.is_recurring ? `Recurring tip` : "Tip",
  };
};

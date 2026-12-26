import { Chip } from "../components/chip";
import { KeyValue, KeyValues } from "../components/key-value";
import { Link } from "../components/link";
import { PlatformLayout } from "../components/platform-layout";

interface IStocksDetails {
  ticker: string;
  shares: string;
  amount: string;
}

interface IIraQcdDetails {
  amount: string;
  custodian?: string;
}

export interface IData {
  type: "stocks" | "ira_qcd";
  recipient_name: string;
  recipient_url: string;
  donor_email: string;
  details: IStocksDetails | IIraQcdDetails;
  campaign_name?: string;
  campaign_url?: string;
}

function is_stocks(
  type: IData["type"],
  details: IData["details"]
): details is IStocksDetails {
  return type === "stocks";
}

function Jsx(d: IData) {
  return (
    <PlatformLayout>
      <KeyValues>
        <KeyValue
          label="Type"
          value={d.type === "stocks" ? "Stock Donation" : "IRA/QCD Donation"}
        />
        <KeyValue label="Recipient" value={d.recipient_name} />
        <KeyValue
          label="Recipient URL"
          value={<Link href={d.recipient_url}>{d.recipient_url}</Link>}
        />
        {d.campaign_name && (
          <KeyValue label="Campaign" value={d.campaign_name} />
        )}
        {d.campaign_url && (
          <KeyValue
            label="Campaign URL"
            value={<Link href={d.campaign_url}>{d.campaign_url}</Link>}
          />
        )}
        {is_stocks(d.type, d.details) ? (
          <>
            <KeyValue label="Ticker" value={<Chip>{d.details.ticker}</Chip>} />
            <KeyValue label="Shares" value={d.details.shares} />
            <KeyValue label="Amount" value={`$${d.details.amount}`} />
          </>
        ) : (
          <>
            <KeyValue label="Amount" value={`$${d.details.amount}`} />
            {d.details.custodian && (
              <KeyValue label="Custodian" value={d.details.custodian} />
            )}
          </>
        )}
        <KeyValue label="Donor" value={d.donor_email} />
      </KeyValues>
    </PlatformLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject: "Donor confirmed — incoming transfer expected",
  };
};

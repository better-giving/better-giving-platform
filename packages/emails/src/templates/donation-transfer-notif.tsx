import { KeyValue } from "../components/key-value";
import { PlatformLayout } from "../components/platform-layout";

interface IStocksDetails {
  ticker: string;
  shares: string;
  /** the part of `shares` that is the contribution to Better Giving */
  contribution_shares?: string;
  /** left out when the gift was pledged in shares alone */
  amount?: string;
}

interface IIraQcdDetails {
  amount: string;
  /** the part of `amount` that is the contribution to Better Giving */
  contribution?: string;
  custodian?: string;
}

export interface IData {
  type: "stocks" | "ira_qcd";
  recipient_name: string;
  recipient_url: string;
  donor_email: string;
  donor_name?: string;
  /** the gift's donation, which staff settle it on */
  donation_id?: string;
  /** what the donor quotes to their broker or custodian */
  reference?: string;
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
      <KeyValue
        label="Type"
        value={d.type === "stocks" ? "Stock Donation" : "IRA/QCD Donation"}
      />
      {d.donation_id && <KeyValue label="Donation ID" value={d.donation_id} />}
      {d.reference && <KeyValue label="Reference" value={d.reference} />}
      <KeyValue label="Recipient" value={d.recipient_name} />
      <KeyValue label="Recipient URL" value={d.recipient_url} />
      {d.campaign_name && <KeyValue label="Campaign" value={d.campaign_name} />}
      {d.campaign_url && (
        <KeyValue label="Campaign URL" value={d.campaign_url} />
      )}
      {is_stocks(d.type, d.details) ? (
        <>
          <KeyValue label="Ticker" value={d.details.ticker} />
          <KeyValue label="Shares" value={d.details.shares} />
          {d.details.contribution_shares && (
            <KeyValue
              label="Of which to Better Giving"
              value={d.details.contribution_shares}
            />
          )}
          {d.details.amount && (
            <KeyValue label="Amount" value={`$${d.details.amount}`} />
          )}
        </>
      ) : (
        <>
          <KeyValue label="Amount" value={`$${d.details.amount}`} />
          {d.details.contribution && (
            <KeyValue
              label="Of which to Better Giving"
              value={`$${d.details.contribution}`}
            />
          )}
          {d.details.custodian && (
            <KeyValue label="Custodian" value={d.details.custodian} />
          )}
        </>
      )}
      {d.donor_name && <KeyValue label="Donor name" value={d.donor_name} />}
      <KeyValue label="Donor" value={d.donor_email} />
    </PlatformLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject: "Donor confirmed — incoming transfer expected",
  };
};

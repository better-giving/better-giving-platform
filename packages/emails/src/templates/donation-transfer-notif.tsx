import { Chip } from "../components/chip";
import { Code } from "../components/code";
import { KeyValue, KeyValues } from "../components/key-value";
import { Link } from "../components/link";
import { PlatformLayout } from "../components/platform-layout";

interface IStocksDetails {
  ticker: string;
  shares: string;
  /** the part of `shares` that is the contribution to Better Giving */
  contribution_shares?: string;
  /** left out when the gift was pledged in shares alone */
  amount?: string;
}

/** an IRA gift's or a check's, both in dollars */
interface IAmountDetails {
  amount: string;
  /** the part of `amount` that is the contribution to Better Giving */
  contribution?: string;
  custodian?: string;
}

export interface IData {
  type: "stocks" | "ira_qcd" | "check";
  recipient_name: string;
  recipient_url: string;
  donor_email: string;
  donor_name?: string;
  /** the gift's donation, which staff settle it on */
  donation_id?: string;
  /** what the donor quotes to their broker or custodian, or writes in a check's
   * memo */
  reference?: string;
  details: IStocksDetails | IAmountDetails;
  campaign_name?: string;
  campaign_url?: string;
}

function is_stocks(
  type: IData["type"],
  details: IData["details"]
): details is IStocksDetails {
  return type === "stocks";
}

/** a check goes by the name staff record it under */
const TYPE: Record<IData["type"], string> = {
  stocks: "Stock Donation",
  ira_qcd: "IRA/QCD Donation",
  check: "Cheque Donation",
};

function Jsx(d: IData) {
  return (
    <PlatformLayout>
      <KeyValues>
        <KeyValue label="Type" value={TYPE[d.type]} />
        {d.donation_id && (
          <KeyValue label="Donation ID" value={<Code>{d.donation_id}</Code>} />
        )}
        {d.reference && (
          <KeyValue label="Reference" value={<Code>{d.reference}</Code>} />
        )}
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
      </KeyValues>
    </PlatformLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject:
      data.type === "check"
        ? "Donor confirmed: cheque in the mail"
        : "Donor confirmed: incoming transfer expected",
  };
};

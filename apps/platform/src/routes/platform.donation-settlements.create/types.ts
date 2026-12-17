export type { ISettlementPreview } from "$/settlement/preview";

export interface INpoOpt {
  id: number;
  name: string;
}

export type TFrom = "cheque" | "daf" | "stocks" | "match" | "ach" | "wire";
export type TBankFrom = "ach" | "wire";
export type TReceiptTo = "" | "donor" | "none";
export type TBankStep = "bank" | "donor";

export const is_bank_method = (from: TFrom): from is TBankFrom =>
  from === "ach" || from === "wire";

export const FROM_OPTIONS: TFrom[] = [
  "cheque",
  "daf",
  "stocks",
  "match",
  "ach",
  "wire",
];

export const FROM_LABEL: Record<TFrom, string> = {
  cheque: "Cheque",
  daf: "DAF",
  stocks: "Stocks",
  match: "Employer match",
  ach: "ACH",
  wire: "Wire transfer",
};

export interface IFormValues {
  from: TFrom;
  npo: INpoOpt | undefined;
  donor_name: string;
  donor_email: string;
  /** posted deposit for bank transfers; net amount for existing methods */
  net: string;
  /** documented gross gift for bank transfers; derived from net + incoming_fee until edited */
  gross: string;
  /** true when finance explicitly overrode the auto-summed gross gift */
  gross_manual: boolean;
  /** receiving bank fee (explicit "0.00" for fee-free transfers) */
  incoming_fee: string;
  /** YYYY-MM-DD, the calendar day the bank received the transfer */
  received_on: string;
  /** explicit donor tax receipt decision for bank transfers (no default) */
  receipt_to: TReceiptTo;
  reference: string;
  /**
   * the donor's original gift an employer's payment matches — the id printed on
   * the donation page and in the filing pack as `Donation {id}`, which is what
   * an employer is asked to quote. never the employer's own new row.
   */
  for_donation_id: string;
}

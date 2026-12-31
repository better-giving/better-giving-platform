export interface IWirePayout {
  /** the payout's id */
  id: string;
  /** who the payout is for: the donor's email, else name ("Donation" when
   * the gift has neither on record); "Savings" or "Investments" for a
   * withdrawal */
  label: string;
  /** the payout's source id, masked to its first and last 4 characters */
  ref: string;
  /** iso; when the payout was created */
  date: string;
  amount: number;
}

/** what staff type into the bank's wire form, as saved for the nonprofit */
export interface IWireDetails {
  account_holder: string;
  holder_address: string | null;
  /** the account number, or the iban where the country uses one */
  account_number: string;
  /** the currency the account holds, iso 4217 */
  currency: string;
  bank_name: string;
  bank_address: string | null;
  /** at least one of `swift_bic` and `routing_number` is set */
  swift_bic: string | null;
  routing_number: string | null;
  intermediary_bank: string | null;
  note: string | null;
}

/** a nonprofit paid by manual wire with payouts pending */
export interface IManualWireRow {
  npo_id: number;
  name: string;
  /** the pending payouts' total, to the cent */
  gross: number;
  /** gross − net: positive is deducted for what the npo owes, negative is
   * added for what it is due back, zero when neither */
  owed: number;
  /** what the wire must carry before its fee */
  net: number;
  /** the npo's own payout minimum, else the platform's */
  minimum: number;
  /** the account the wire goes to, as a `bank_summary`: the saved wire details',
   * else the default bank account's, else "No bank account on file" */
  bank: string;
  /** null until staff save them */
  details: IWireDetails | null;
  /** the default bank account's summary, when `details` name another account */
  other_bank: string | null;
  /** oldest first */
  payouts: IWirePayout[];
}

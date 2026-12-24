/** how a filed bank account is named everywhere it shows: its currency, and
 * the last four of its account number when Wise returned one. some
 * recipients (an iban, for one) come back with no account number */
export const bank_summary = (
  currency: string,
  account_number: string | undefined
): string => {
  const account = `${currency.toUpperCase()} account`;
  const number = account_number?.trim();
  return number && number.length >= 4
    ? `${account} ending in ${number.slice(-4)}`
    : account;
};

/** the currency a `bank_summary` names; undefined for one worded another way,
 * as an account filed with wise's own summary is */
export const summary_currency = (summary: string): string | undefined =>
  /^([A-Z]{3}) account(?: ending in |$)/.exec(summary)?.[1];

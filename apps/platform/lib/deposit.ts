/** the account a nonprofit wires money into its savings or investments at */
export const BANK_DETAILS = {
  account_name: "Better Giving",
  account_number: "822000812545",
  routing_number: "026073150",
  swift_code: "CMFGUS33",
  account_type: "Checking",
  bank_name: "Community Federal Savings Bank",
  bank_address: "89-16 Jamaica Ave, Woodhaven, NY, 11421, United States",
} as const;

export type TDepositAccount = "savings" | "investments";

/** the nonprofit's name as the memo carries it: uppercase, spaces as
 * underscores, at most 30 characters */
export const memo_name = (name: string | null | undefined) =>
  (name ?? "").toUpperCase().replace(/\s+/g, "_").slice(0, 30);

/** the reference memo that files a wire to the nonprofit's account */
export const deposit_memo = (
  name: string,
  npo_id: string | number,
  account: TDepositAccount
) => `${name}+${npo_id}+${account === "savings" ? "S" : "I"}`;

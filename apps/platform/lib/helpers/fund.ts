import { is_funded_member } from "../settlement/funded-members";

/** a fund gift pays the fiscal sponsorship fee on each funded member's share,
 * so one sponsored member among those settlement splits across is enough */
export const fund_has_sponsored = (
  members: readonly { fiscal_sponsored: boolean; active?: boolean }[]
): boolean => members.some((m) => is_funded_member(m) && m.fiscal_sponsored);

/** a fund gift pays the fiscal sponsorship fee on each sponsored member's
 * share, so one sponsored member is enough */
export const fund_has_sponsored = (
  members: readonly { fiscal_sponsored: boolean }[]
): boolean => members.some((m) => m.fiscal_sponsored);

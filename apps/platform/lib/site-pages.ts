/** the admin pages of a hosted nonprofit: the landing and what sits under it
 * (payouts, grant items, deposit and transfer), savings, investments, banking
 * and referrals. the one list that draws the menu and gates the layout, for a
 * person signed in through the site and for a Better Giving account alike */
export const SITE_PAGES = [
  "dashboard",
  "savings",
  "investments",
  "banking",
  "referrals",
] as const;

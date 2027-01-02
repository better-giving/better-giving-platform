import { donation_nonprofit_notif } from "emails";

/** an IRA / QCD gift to a nonprofit */
const { node } = donation_nonprofit_notif.template({
  base_url: "https://better.giving",
  id: "TXN-2025-001236",
  date: "December 27, 2025",
  amount: { value: 1250, currency: "USD", value_usd: 1250 },
  to_id: "12345",
  to_name: "Save The Rainforest Foundation",
  from: { first_name: "Arthur", full_name: "Arthur Pendelton" },
  is_recurring: false,
  gift_type: "IRA / QCD",
});

export default () => node;

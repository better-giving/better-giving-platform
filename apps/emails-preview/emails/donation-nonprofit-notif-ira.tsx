import { donation_nonprofit_notif } from "emails";

/** an IRA / QCD gift to a nonprofit */
const { node } = donation_nonprofit_notif.template({
  base_url: "https://better.giving",
  id: "0195c1f0-4c37-7c1a-b8f1-1f1f0a2f9d3f",
  date: "2025-12-27 10:00:00 (UTC)",
  amount: { value: 1250, currency: "USD", value_usd: 1250 },
  to_id: "12345",
  to_name: "Save The Rainforest Foundation",
  from: { first_name: "Arthur", full_name: "Arthur Pendelton" },
  is_recurring: false,
  gift_type: "IRA / QCD",
});

export default () => node;

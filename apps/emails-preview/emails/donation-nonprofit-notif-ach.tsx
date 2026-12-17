import { donation_nonprofit_notif } from "emails";

/** an ACH transfer sent straight to our bank */
const { node } = donation_nonprofit_notif.template({
  base_url: "https://better.giving",
  id: "TXN-2025-001234",
  date: "December 17, 2025",
  amount: { value: 123.45, currency: "USD", value_usd: 123.45 },
  to_id: "12345",
  to_name: "Save The Rainforest Foundation",
  from: { first_name: "Jane", full_name: "Jane Doe" },
  is_recurring: false,
  bank_transfer: "ACH transfer",
});

export default () => node;

import { donation_receipt } from "emails";

/** shares given through the donor's broker, part of them for Better Giving */
const { node } = donation_receipt.template({
  base_url: "https://better.giving",
  id: "TXN-2025-001234",
  date: "2025-12-17 09:30:00 (UTC)",
  received_on: "Dec 17, 2025",
  amount: { value: 1234.5, currency: "USD", value_usd: 1234.5 },
  to_name: "Save The Rainforest Foundation",
  from: { first_name: "Jane", full_name: "Jane Doe" },
  tax_receipt_id: "TR-2025-001234",
  stock: "10.5 shares of ACME Corporation common stock (ACME)",
  lines: [
    {
      kind: "beneficiary",
      name: "Save The Rainforest Foundation",
      amount: { value: 1111.05, currency: "USD", value_usd: 1111.05 },
    },
    {
      kind: "tip",
      name: "Better Giving",
      amount: { value: 123.45, currency: "USD", value_usd: 123.45 },
    },
  ],
});

export default () => node;

import { donation_receipt } from "emails";

/** a gift pledged as a check, once the check arrived */
const { node } = donation_receipt.template({
  base_url: "https://better.giving",
  id: "TXN-2025-001234",
  date: "2025-12-17 09:30:00 (UTC)",
  received_on: "Dec 17, 2025",
  amount: { value: 250, currency: "USD", value_usd: 250 },
  to_name: "Save The Rainforest Foundation",
  from: { first_name: "Jane", full_name: "Jane Doe" },
  tax_receipt_id: "TR-2025-001234",
  is_check: true,
  lines: [
    {
      kind: "beneficiary",
      name: "Save The Rainforest Foundation",
      amount: { value: 250, currency: "USD", value_usd: 250 },
    },
  ],
});

export default () => node;

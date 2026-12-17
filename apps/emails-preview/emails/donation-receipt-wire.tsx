import { donation_receipt } from "emails";

/** a wire sent straight to our bank, by an organization */
const { node } = donation_receipt.template({
  base_url: "https://better.giving",
  id: "TXN-2025-001234",
  date: "December 17, 2025",
  amount: { value: 1000, currency: "USD", value_usd: 1000 },
  to_name: "Save The Rainforest Foundation",
  from: {
    first_name: "Example Family Foundation",
    full_name: "Example Family Foundation",
  },
  tax_receipt_id: "TR-2025-001234",
  is_bg: false,
  bank_transfer: "wire transfer",
  lines: [
    {
      kind: "beneficiary",
      name: "Save The Rainforest Foundation",
      amount: { value: 1000, currency: "USD", value_usd: 1000 },
    },
  ],
});

export default () => node;

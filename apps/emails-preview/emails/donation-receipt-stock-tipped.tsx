import { donation_receipt } from "emails";

const usd = (value: number) => ({ value, currency: "USD", value_usd: value });

/** shares that paid for a gift and its tip: the gift's receipt */
const { node } = donation_receipt.template({
  base_url: "https://better.giving",
  id: "TXN-2025-001234",
  date: "2025-12-17 09:30:00 (UTC)",
  received_on: "Dec 17, 2025",
  amount: usd(1111.05),
  to_name: "Save The Rainforest Foundation",
  from: { first_name: "Jane", full_name: "Jane Doe" },
  tax_receipt_id: "TR-2025-001234",
  stock: "10 shares of ACME Corporation common stock (ACME)",
  is_part_of_sale: true,
  lines: [
    {
      kind: "beneficiary",
      name: "Save The Rainforest Foundation",
      amount: usd(1111.05),
    },
  ],
});

export default () => node;

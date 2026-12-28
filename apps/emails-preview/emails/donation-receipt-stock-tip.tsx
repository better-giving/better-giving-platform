import { donation_receipt } from "emails";

const usd = (value: number) => ({ value, currency: "USD", value_usd: value });

/** shares that paid for a gift and its tip: the tip's receipt */
const { node } = donation_receipt.template({
  base_url: "https://better.giving",
  id: "TXN-2025-001234",
  date: "2025-12-17 09:30:00 (UTC)",
  received_on: "Dec 17, 2025",
  amount: usd(123.45),
  to_name: "Better Giving",
  from: { first_name: "Jane", full_name: "Jane Doe" },
  tax_receipt_id: "TR-2025-001235",
  stock: "10 shares of ACME Corporation common stock (ACME)",
  is_part_of_sale: true,
  is_bg: true,
  is_tip: true,
  lines: [
    {
      kind: "beneficiary",
      name: "Better Giving",
      amount: usd(123.45),
    },
  ],
});

export default () => node;

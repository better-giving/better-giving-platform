import { donation_receipt } from "emails";

const usd = (value: number) => ({ value, currency: "USD", value_usd: value });

const { node } = donation_receipt.template({
  base_url: "https://better.giving",
  id: "TXN-2025-004872",
  date: "December 17, 2025",
  amount: usd(100),
  to_name: "Alder Pantry and Birch Kitchen",
  from: { first_name: "Jane", full_name: "Jane Doe" },
  tax_receipt_id: "TR-2025-004872",
  lines: [
    { kind: "beneficiary", name: "Alder Pantry", amount: usd(50) },
    { kind: "beneficiary", name: "Birch Kitchen", amount: usd(50) },
  ],
});

export default () => node;

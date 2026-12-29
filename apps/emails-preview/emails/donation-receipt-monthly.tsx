import { donation_receipt } from "emails";

const usd = (value: number) => ({ value, currency: "USD", value_usd: value });

/** a charge of a monthly gift made on the nonprofit's own site */
const { node } = donation_receipt.template({
  base_url: "https://better.giving",
  gift_url: "https://hope.better.giving/gift/7Qk3-mVx9Lr2NpA4",
  repeats: "monthly",
  id: "TXN-2026-002718",
  date: "December 17, 2026",
  amount: usd(25.98),
  to_name: "Hope Community Food Bank and Family Shelter of Greater Springfield",
  from: {
    first_name: "Jane",
    full_name: "Jane Doe",
    address: "123 Main St, San Francisco, CA 94105",
  },
  tax_receipt_id: "TR-2026-002718",
  lines: [
    {
      kind: "beneficiary",
      name: "Hope Community Food Bank and Family Shelter of Greater Springfield",
      amount: usd(25),
    },
    { kind: "fee", name: "Better Giving", amount: usd(0.98) },
  ],
});

export default () => node;

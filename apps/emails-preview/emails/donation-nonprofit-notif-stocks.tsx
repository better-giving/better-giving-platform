import { donation_nonprofit_notif } from "emails";

/** a settled stock gift to a nonprofit with a long name */
const { node } = donation_nonprofit_notif.template({
  base_url: "https://better.giving",
  id: "TXN-2025-001235",
  date: "December 27, 2025",
  amount: { value: 500, currency: "USD", value_usd: 500 },
  to_id: "12345",
  to_name:
    "International Coalition for Sustainable Community Reforestation and Watershed Protection",
  from: {
    first_name: "Jane",
    full_name: "Jane Doe",
    address: "456 Oak Ave, New York, NY 10001",
  },
  is_recurring: false,
  gift_type: "Stocks",
});

export default () => node;

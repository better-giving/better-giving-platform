import { donation_error } from "emails";

const { node } = donation_error.template({
  donor_first_name: "Jane",
  recipient_name: "Save The Rainforest Foundation",
  reason: "The amount paid is less than the minimum we can process.",
  below_minimum: {
    paid: { value: 4.25, currency: "XRP" },
    minimum: { value: 11.8063, currency: "XRP" },
  },
});

export default () => node;

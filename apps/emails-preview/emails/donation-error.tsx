import { donation_error } from "emails";

const { node } = donation_error.template({
  donor_first_name: "Jane",
  recipient_name: "Save The Rainforest Foundation",
  reason:
    "The customer's bank account could not be debited because it has insufficient funds.",
  reference: "pi_3SampleQ7Lk2eXvB0r4TtYz1",
});

export default () => node;

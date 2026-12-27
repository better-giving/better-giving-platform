import { bank_request_confirm } from "emails";

const { node } = bank_request_confirm.template({
  url: "https://better.giving/bank-confirm?token=sample",
  account: "EUR account ending in 1234",
  npo_name: "Sample Nonprofit",
  expires_in: "72 hours",
});

export default () => node;

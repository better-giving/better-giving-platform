import { bank_code } from "emails";

const { node } = bank_code.template({
  code: "482913",
  expires_in: "10 minutes",
});

export default () => node;

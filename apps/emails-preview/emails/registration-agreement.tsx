import { registration_agreement } from "emails";

const { node } = registration_agreement.template({
  registrant_first_name: "Jane",
  org_name: "Save The Rainforest Foundation",
  w9: true,
  sign_url:
    "https://better.giving/register/00000000-0000-0000-0000-000000000000/sign",
});

export default () => node;

import { registration_document } from "emails";

const { node } = registration_document.template({
  doc: "fsa",
  registrant_first_name: "Jane",
  org_name: "Save The Rainforest Foundation",
  sign_url:
    "https://better.giving/register/00000000-0000-0000-0000-000000000000/sign",
});

export default () => node;

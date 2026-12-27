import { site_live } from "emails";

const { node } = site_live.template({
  first_name: "Marisol",
  accepted: true,
  npo_name: "Lantern Street Pantry",
  site_host: "lantern-street.better.giving",
  email: "marisol@lanternstreet.org",
});

export default () => node;

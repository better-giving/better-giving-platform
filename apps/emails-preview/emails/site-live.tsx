import { site_live } from "emails";

const { node } = site_live.template({
  first_name: "Marisol",
  accepted: true,
  npo_name: "Lantern Street Pantry",
  site_host: "lantern-street.better.giving",
  email: "marisol@lanternstreet.org",
  join: {
    url: "https://lantern-street.better.giving/join?token=example",
    expires_at: "2026-12-26T09:00:00.000Z",
  },
});

export default () => node;

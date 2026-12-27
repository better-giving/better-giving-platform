import { banking } from "emails";

const { node } = banking.change_template({
  change: "added",
  account: "Chase ····4821",
  npo_name: "Lantern Street Pantry",
  changed_at: "2026-12-09T18:42:00.000Z",
  under_review: true,
  now: new Date("2026-12-09T18:43:00.000Z"),
});

export default () => node;

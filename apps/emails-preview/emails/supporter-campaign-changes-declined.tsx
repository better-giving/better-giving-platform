import { supporter_campaign_notif } from "emails";

const { node } = supporter_campaign_notif.changes_declined({
  to_name: "Maren",
  npo_name: "Riverside Community Food Bank",
  campaign_name: "Winter Meals for 200 Families",
  url: "https://better.giving/campaigns/winter-meals/edit",
  message:
    "The new goal is more than we can use this winter.\n\nPlease keep it at $4,000.",
});

export default () => node;

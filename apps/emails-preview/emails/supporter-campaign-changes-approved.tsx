import { supporter_campaign_notif } from "emails";

const { node } = supporter_campaign_notif.changes_approved({
  to_name: "Maren",
  npo_name: "Riverside Community Food Bank",
  campaign_name: "Winter Meals for 300 Families",
  url: "https://better.giving/org/riverside-community-food-bank/winter-meals",
});

export default () => node;

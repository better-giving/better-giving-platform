import { supporter_campaign_notif } from "emails";

const { node } = supporter_campaign_notif.ended({
  to_name: "Maren",
  npo_name: "Riverside Community Food Bank",
  campaign_name: "Winter Meals for 200 Families",
  url: "https://better.giving/org/riverside-community-food-bank/winter-meals",
  message:
    "Thank you for all of this. The winter program is fully funded, so we're closing the page early.",
  ended_on: "Dec 21, 2026",
  raised_usd: 3120,
  donors: 38,
});

export default () => node;

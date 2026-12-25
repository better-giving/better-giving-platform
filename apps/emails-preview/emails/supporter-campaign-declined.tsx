import { supporter_campaign_notif } from "emails";

const { node } = supporter_campaign_notif.declined({
  to_name: "Maren",
  npo_name: "Riverside Community Food Bank",
  campaign_name: "Winter Meals for 200 Families",
  url: "https://better.giving/campaigns/winter-meals/edit",
  message:
    "Please take out the line about driving boxes to homes. We stopped home delivery in October. We'd be glad to approve it after that.",
});

export default () => node;

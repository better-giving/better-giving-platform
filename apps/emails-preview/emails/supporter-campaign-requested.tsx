import { supporter_campaign_npo_notif } from "emails";

const { node } = supporter_campaign_npo_notif.requested({
  to_name: "Ines",
  npo_name: "Riverside Community Food Bank",
  campaign_name: "Winter Meals for 200 Families",
  supporter_name: "Maren Osei",
  url: "https://better.giving/admin/campaigns/winter-meals",
  goal_usd: 4000,
  ends_on: "Jan 31, 2027",
});

export default () => node;

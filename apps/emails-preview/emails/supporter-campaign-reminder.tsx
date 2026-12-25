import { supporter_campaign_npo_notif } from "emails";

const { node } = supporter_campaign_npo_notif.reminder({
  to_name: "Ines",
  npo_name: "Riverside Community Food Bank",
  campaign_name: "Winter Meals for 200 Families",
  supporter_name: "Maren Osei",
  url: "https://better.giving/admin/campaigns/winter-meals",
  kind: "campaign",
  sent_on: "Nov 28, 2026",
});

export default () => node;

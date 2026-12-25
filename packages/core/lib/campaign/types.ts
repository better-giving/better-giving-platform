export const CAMPAIGN_TYPES = [
  "year_end",
  "emergency",
  "building",
  "event",
  "tribute",
  "monthly",
  "program",
  "other",
] as const;

export type TCampaignType = (typeof CAMPAIGN_TYPES)[number];

export const CAMPAIGN_STATUSES = ["draft", "live", "ended"] as const;

export type TCampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

/** longest slug a campaign takes, typed, suggested or made by the connector */
export const CAMPAIGN_SLUG_MAX = 45;

/** the story's cap, for a form's counter and for the save */
export const STORY_MAX_CHARS = 8000;

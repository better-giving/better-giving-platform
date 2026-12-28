import type { Amount } from "./figures";

/** the made-up nonprofit both pictures show. the report's total is the sum of
 *  the three campaigns */
export const NONPROFIT = "Lanternfield Community Gardens";
export const TOTAL: Amount = "$26,580.50";

export interface ICampaign {
  name: string;
  raised: Amount;
  goal: string;
  percent: number;
  ends: string;
}

export const campaigns: ICampaign[] = [
  {
    name: "Spring planting",
    raised: "$18,420.00",
    goal: "$25,000",
    percent: 74,
    ends: "Ends May 31, 2027",
  },
  {
    name: "Greenhouse repairs",
    raised: "$6,300.50",
    goal: "$9,000",
    percent: 70,
    ends: "Ends Jun 30, 2027",
  },
  {
    name: "Seed library",
    raised: "$1,860.00",
    goal: "$3,000",
    percent: 62,
    ends: "No end date",
  },
];

/** what the person asks, in the opening picture and in every app's last step */
export const ASK = "Show me my published campaigns.";

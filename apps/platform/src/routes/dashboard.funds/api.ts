import { user_ctx } from "#/.server/auth";
import { goal_amount } from "#/routes/org.$org.$campaign/format";
import type { TSupporterCampaignStatus } from "@/campaign/supporter";
import { funds_batch_get, type IFundRow } from "$/pg/queries/fund";
import {
  type ISupporterCampaign,
  sc_list_for_supporter,
} from "$/pg/queries/supporter-campaign";
import { user_funds as get_user_funds } from "$/pg/queries/user";
import type { Route } from "./+types/route";

export interface IMyCampaign {
  id: string;
  status: TSupporterCampaignStatus;
  name: string;
  npo_name: string;
  image: string | null;
  /** the day it ended once it has, else the day it will */
  ends_at: string | null;
  /** null until the campaign has been live */
  raised: number | null;
  goal: number | null;
  created_at: string;
}

export interface LoaderData {
  /** what the person needs to act on first, then live, then ended */
  campaigns: IMyCampaign[];
  funds: IFundRow[];
  now: string;
}

function my_campaign(row: ISupporterCampaign): IMyCampaign {
  const { page, campaign, npo } = row;
  const raised = campaign?.raised ?? null;
  return {
    id: row.id,
    status: row.status,
    name: page.name,
    npo_name: npo.name,
    image: page.banner ?? npo.image,
    ends_at: row.ended?.at ?? page.ends_at,
    raised,
    goal: raised === null ? null : goal_amount(campaign?.target, raised),
    created_at: row.created_at,
  };
}

export const user_funds = async ({ context }: Route.LoaderArgs) => {
  const user = context.get(user_ctx);

  const [campaigns, funds] = await Promise.all([
    sc_list_for_supporter(user.id),
    get_user_funds(user.id).then(funds_batch_get),
  ]);

  return {
    campaigns: campaigns.map(my_campaign),
    funds,
    now: new Date().toISOString(),
  } satisfies LoaderData;
};

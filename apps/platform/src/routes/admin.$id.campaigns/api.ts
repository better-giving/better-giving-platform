import { href } from "react-router";
import { literal, object, picklist, safeParse, string, variant } from "valibot";
import { admin_ctx, user_ctx } from "#/.server/auth";
import { get_funds_npo_memberof } from "#/.server/funds";
import { dataWithError, dataWithSuccess } from "#/.server/toast";
import { goal_amount } from "#/routes/org.$org.$campaign/format";
import { supporter_message } from "@/campaign/supporter";
import { resp } from "@/helpers/https";
import { campaign_list, campaign_shown_status } from "$/pg/queries/campaign";
import { npo_set_featured_campaign } from "$/pg/queries/fund";
import { npo_get } from "$/pg/queries/npo";
import {
  type INpoSupporterCampaign,
  sc_end_by_npo,
  sc_get_for_npo,
  sc_list_for_npo,
  sc_waiting_count,
} from "$/pg/queries/supporter-campaign";
import { notify_ended } from "$/supporter-campaign-notices";
import type { Route } from "./+types/route";

/** what a row of the supporters tab shows */
function to_listed({ page, npo, campaign, ...row }: INpoSupporterCampaign) {
  const raised = campaign?.raised ?? 0;
  return {
    id: row.id,
    name: page.name,
    supporter_name: row.supporter.name,
    image: page.banner ?? npo.image,
    request_id: row.request_id,
    sent_at: row.sent_at,
    has_changes: row.changes !== null,
    ends_at: row.ended ? row.ended.at : page.ends_at,
    raised,
    goal: campaign && goal_amount(campaign.target, raised),
    public_to: href("/org/:org/:campaign", {
      org: npo.slug || String(npo.id),
      campaign: page.slug,
    }),
  };
}

export type IListedCampaign = ReturnType<typeof to_listed>;

export const loader = async ({ context, url }: Route.LoaderArgs) => {
  const id = context.get(admin_ctx);
  const endow = await npo_get(id);
  if (!endow) throw resp.status(404);

  // "fundraisers" is this tab's previous query value; an old bookmarked link
  // must keep landing on the supporters view
  const tab = url.searchParams.get("tab");
  if (tab === "supporters" || tab === "fundraisers") {
    // org-created funds list on Your campaigns; a stale ?creator= is ignored
    const [funds, lists] = await Promise.all([
      get_funds_npo_memberof(id, { creator: "others" }),
      sc_list_for_npo(id),
    ]);
    return {
      view: "supporters" as const,
      endow,
      funds,
      to_review: lists.to_review.map(to_listed),
      live: lists.live.map(to_listed),
      ended: lists.ended.map(to_listed),
      waiting: lists.to_review.length,
      user: context.get(user_ctx),
    };
  }

  // org funds fold into campaigns (BG-1943). a folded fund lives on as its
  // campaign, so it is excluded here; an org fund not yet folded (the backfill
  // is gated) still lists alongside the real campaigns so it never vanishes
  const [campaigns, org_funds, waiting] = await Promise.all([
    campaign_list(id),
    get_funds_npo_memberof(id, { creator: "ours", exclude_folded: true }),
    sc_waiting_count(id),
  ]);
  return {
    view: "campaigns" as const,
    endow,
    campaigns: campaigns.map((c) => ({
      ...c,
      status_label: campaign_shown_status(c),
    })),
    org_funds,
    waiting,
  };
};

const row_action = variant("intent", [
  object({
    intent: literal("feature"),
    campaign_id: string(),
    // the state asked for, so a repeated post lands the same
    featured: picklist(["true", "false"]),
  }),
  object({
    intent: literal("end"),
    campaign_id: string(),
    message: supporter_message,
  }),
]);

/** the star and the ending of a supporter's campaign */
export const action = async ({ context, request }: Route.ActionArgs) => {
  const npo_id = context.get(admin_ctx);
  const form = safeParse(
    row_action,
    Object.fromEntries(await request.formData())
  );
  if (!form.success) throw resp.status(400, form.issues[0].message);
  const id = form.output.campaign_id;
  const row = await sc_get_for_npo(npo_id, id);
  if (!row || row.status === "hidden") throw resp.status(404);

  if (form.output.intent === "feature") {
    const on = form.output.featured === "true";
    const now = await npo_set_featured_campaign(npo_id, id, on);
    if (!on) return dataWithSuccess(null, "No longer featured.");
    return now === id
      ? dataWithSuccess(
          null,
          "Featured. It shows first on your Better Giving page."
        )
      : dataWithError(null, "An ended campaign can't be featured.");
  }

  const { message } = form.output;
  const done = await sc_end_by_npo({ npo_id, id, message });
  if (done === "refused") {
    return dataWithError(null, "This campaign has already ended.");
  }
  await notify_ended({ campaign_id: id, message });
  return dataWithSuccess(null, `${done.name} has ended`);
};

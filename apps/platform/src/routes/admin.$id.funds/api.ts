import { href, redirect } from "react-router";
import { safeParse } from "valibot";
import { admin_ctx } from "#/.server/auth";
import { dataWithError, dataWithSuccess } from "#/.server/toast";
import { fund_is_open } from "@/campaign/is-open";
import { fund_id } from "@/campaign/schema";
import { resp } from "@/helpers/https";
import { msg } from "@/queue";
import { enqueue } from "$/kit/queue";
import {
  fund_get_or_slug,
  fund_has_member,
  fund_member_remove,
  fund_members_get,
  npo_toggle_featured_fund,
} from "$/pg/queries/fund";
import { npo_get } from "$/pg/queries/npo";
import type { Route } from "./+types/route";
import { fund_creator } from "./creator";

export const loader = ({ context, url }: Route.LoaderArgs) => {
  const id = context.get(admin_ctx);
  const creator = fund_creator(url.searchParams.get("creator"));
  const q = new URLSearchParams({ tab: "supporters" });
  if (creator) q.set("creator", creator);
  return redirect(`${href("/admin/:id/campaigns", { id: String(id) })}?${q}`);
};

export const action = async (x: Route.ActionArgs) => {
  const id = x.context.get(admin_ctx);

  const fv = await x.request.formData();
  const p = safeParse(fund_id, fv.get("fund_id"));
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const fid = p.output;

  const fund = await fund_get_or_slug(fid);
  if (!fund) return dataWithError(null, "Campaign not found");

  const is_member = await fund_has_member(fund.id, id);
  if (!is_member) {
    return dataWithError(null, "You're no longer part of this campaign.");
  }

  if (fv.get("intent") === "feature") return feature(id, fund);

  const members = await fund_members_get(fund.id);
  const removed = await fund_member_remove(fund.id, id, members.length === 1);
  if (removed) await enqueue(msg("fund-member-removed", removed));

  return dataWithSuccess(
    null,
    "You left this campaign. It will disappear from this list shortly."
  );
};

interface IFeatureFund {
  id: string;
  npo_owner: number | null;
  active: boolean;
  expiration: string | null;
}

/** stars a supporter campaign to show first on the nonprofit's Better Giving
 * page, or unstars the featured one. an ended campaign can't be starred, but
 * a featured one that ended can still be unstarred */
async function feature(npo: number, fund: IFeatureFund) {
  // a campaign the nonprofit runs is already first among its own
  if (fund.npo_owner === npo) {
    return dataWithError(null, "Only supporter campaigns can be featured.");
  }
  const featured = (await npo_get(npo))?.featured_fund_id;
  if (featured !== fund.id && !fund_is_open(fund, new Date())) {
    return dataWithError(null, "An ended campaign can't be featured.");
  }
  const now = await npo_toggle_featured_fund(npo, fund.id);
  return dataWithSuccess(
    null,
    now === fund.id
      ? "Featured. It shows first on your Better Giving page."
      : "No longer featured."
  );
}

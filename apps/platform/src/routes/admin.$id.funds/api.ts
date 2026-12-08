import { href, redirect } from "react-router";
import { picklist, safeParse } from "valibot";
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
  npo_set_featured_fund,
} from "$/pg/queries/fund";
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
  // featuring posts `feature_fund_id`, never `fund_id`: a build from before
  // featuring that answers it finds no `fund_id` and refuses, rather than
  // reading the star as a leave
  const feature_raw = fv.get("feature_fund_id");
  const featuring = feature_raw !== null;
  const p = safeParse(fund_id, featuring ? feature_raw : fv.get("fund_id"));
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const fid = p.output;
  const on = safeParse(picklist(["true", "false"]), fv.get("featured"));
  if (featuring && on.issues) throw resp.status(400, "Unknown request");

  const fund = await fund_get_or_slug(fid);
  if (!fund) return dataWithError(null, "Campaign not found");

  const is_member = await fund_has_member(fund.id, id);
  if (!is_member) {
    return dataWithError(null, "You're no longer part of this campaign.");
  }

  if (featuring) return feature(id, fund, on.output === "true");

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
  published: boolean;
  expiration: string | null;
}

/** sets whether a supporter campaign shows first on the nonprofit's Better
 * Giving page. a campaign that can't show there (ended, closed or a draft)
 * can't be featured, but a featured one that stopped showing can still be
 * unfeatured */
async function feature(npo: number, fund: IFeatureFund, on: boolean) {
  // a campaign the nonprofit runs is already first among its own
  if (on && fund.npo_owner === npo) {
    return dataWithError(null, "Only supporter campaigns can be featured.");
  }
  if (on && !fund_is_open(fund, new Date())) {
    return dataWithError(null, "An ended campaign can't be featured.");
  }
  if (on && !fund.published) {
    return dataWithError(null, "A draft campaign can't be featured.");
  }
  const now = await npo_set_featured_fund(npo, fund.id, on);
  // the request didn't take (the nonprofit left the campaign meanwhile)
  if (on && now !== fund.id) {
    return dataWithError(null, "You're no longer part of this campaign.");
  }
  return dataWithSuccess(
    null,
    now === fund.id
      ? "Featured. It shows first on your Better Giving page."
      : "No longer featured."
  );
}

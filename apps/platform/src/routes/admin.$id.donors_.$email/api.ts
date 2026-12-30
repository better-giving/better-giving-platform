import { admin_ctx } from "#/.server/auth";
import { resp } from "@/helpers/https";
import { partner_usd_for_list } from "$/pg/queries/partner-payment";
import { donor_detail } from "$/pg/queries/subscription";
import type { Route } from "./+types/route";

export const loader = async (x: Route.LoaderArgs) => {
  const npo_id = x.context.get(admin_ctx);
  const email = decodeURIComponent(x.params.email);

  const detail = await donor_detail(npo_id, email);
  if (!detail) throw resp.status(404, "Donor not found");
  const parts = await partner_usd_for_list(
    "dist",
    detail.dists.filter((x) => x.amount_denom !== "USD").map((x) => x.id)
  );
  for (const row of detail.dists) {
    const usd = parts.get(row.id);
    if (!usd) continue;
    row.amount_usd = usd.base;
    row.amount_tip_usd = usd.tip;
    row.amount_fee_allowance_usd = usd.fee_allowance;
  }

  return detail;
};

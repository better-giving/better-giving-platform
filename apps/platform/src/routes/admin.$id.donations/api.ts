import { safeParse } from "valibot";
import { admin_ctx } from "#/.server/auth";
import { endowUpdate } from "#/pages/admin/endow-update-action";
import { donations_search } from "@/donations/schema";
import { resp, search } from "@/helpers/https";
import { npo_donations } from "$/pg/queries/dist";
import { partner_display_for_list } from "$/pg/queries/partner-payment";
import type { Route } from "./+types/route";

export const loader = async (x: Route.LoaderArgs) => {
  const id = x.context.get(admin_ctx);

  const p = safeParse(donations_search, search(x.url));
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const { limit = 10, ...q } = p.output;
  const page = await npo_donations(id, { ...q, limit });
  const parts = await partner_display_for_list(
    "dist",
    page.items.filter((x) => x.amount_denom !== "USD").map((x) => x.id)
  );
  for (const row of page.items) {
    const display = parts.get(row.id);
    if (!display) continue;
    row.amount_usd = display.usd.base;
    if (display.coin) row.amount = display.coin.base;
  }

  return page;
};

export const action = endowUpdate({ redirect: "." });

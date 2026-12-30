import { safeParse } from "valibot";
import { user_ctx } from "#/.server/auth";
import { page_opts } from "@/donations/schema";
import { resp, search } from "@/helpers/https";
import { user_donations_page } from "$/pg/queries/donation";
import { partner_display_for_list } from "$/pg/queries/partner-payment";
import type { Route } from "./+types/route";
import { to_row } from "./helpers";
import { statuses_of } from "./status";

export const loader = async ({ context, url }: Route.LoaderArgs) => {
  const user = context.get(user_ctx);
  const raw = search(url);
  const p = safeParse(page_opts, raw);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const { limit = 10, next: n } = p.output;
  const { items, next } = await user_donations_page(user.email, {
    limit,
    next: n,
    statuses: statuses_of(raw.status),
  });

  const rows = items.map(to_row);
  const parts = await partner_display_for_list(
    "donation",
    rows.filter((x) => x.currency !== "USD").map((x) => x.id)
  );
  for (const row of rows) {
    const display = parts.get(row.id);
    if (!display) continue;
    row.usd_value = display.usd.base;
    if (display.coin) row.amount = display.coin.base;
  }
  return { next, user, items: rows };
};

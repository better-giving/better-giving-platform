import { user_ctx } from "#/.server/auth";
import { resp, search } from "@/helpers/https";
import { user_donations_all } from "$/pg/queries/donation";
import type { Route } from "./+types/dashboard.donations_.export";
import { to_row } from "./dashboard.donations._index/helpers";

/** every row of the donor's Export CSV, under the page's status filter */
export const loader = async ({ context, url }: Route.LoaderArgs) => {
  const user = context.get(user_ctx);
  const { status } = search(url);
  const items = await user_donations_all(user.email, status || undefined);

  return resp.json({ items: items.map(to_row) }, 200, {
    "cache-control": "private, no-store",
  });
};
